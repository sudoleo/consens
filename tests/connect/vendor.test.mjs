/**
 * Putting Claude Code on the computer. Nothing here reaches Anthropic or this
 * computer's own folders: the download is a `curl` of the test, the home a
 * folder that is thrown away.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { run } from "../../connect/process.mjs";
import { ClaudeInstaller, ClaudeKeeper, INSTALLER, targetOf } from "../../connect/vendor.mjs";
import { granted, tempDir, until } from "./helpers.mjs";

const posix = process.platform === "win32" ? test.skip : test;
const PROGRAM = "#!/bin/sh\\necho '2.1.400 (Claude Code)'\\n";
const INSTALLS = `#!/bin/bash\nset -e\nmkdir -p "$HOME/.local/bin"\nprintf "${PROGRAM}" > "$HOME/.local/bin/claude"\nchmod +x "$HOME/.local/bin/claude"\necho done >> "$HOME/ran"\n`;

/** Looks where the installer puts it and nowhere else: this computer may have its own Claude Code. */
async function find({ home }) {
  const command = targetOf(home);
  if (!fs.existsSync(command)) return null;
  const { code, stdout } = await run(command, ["--version"], { env: {} });
  return code === 0 ? { command, version: stdout.split(" ")[0] } : null;
}

/** A home and a PATH whose `curl` writes `script` where it was told to and notes what it was asked for. */
function place(t, script, { curl = `cp "$(dirname "$0")/script" "$out"` } = {}) {
  const home = tempDir(t), bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "script"), script);
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho "$@" >> "${home}/asked"\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done\n${curl}\n`, { mode: 0o755 });
  const started = [];
  const start = (command, args, options) => {
    started.push(command);
    if (command === "/usr/bin/curl") return spawn(path.join(bin, "curl"), args, options);
    if (command === "/bin/bash") return spawn(command, args, options);
    throw new Error("unexpected program");
  };
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ANTHROPIC_API_KEY: "secret" };
  const read = (name) => { try { return fs.readFileSync(path.join(home, name), "utf8"); } catch { return ""; } };
  return { home, env, read, started, installer: (more = {}) => new ClaudeInstaller({ home, env, find, start, ...more }) };
}

posix("the official installer runs once, whole and without the user's keys", async (t) => {
  const here = place(t, `${INSTALLS}[ -z "$ANTHROPIC_API_KEY" ] && echo clean >> "$HOME/ran"\n`);
  const installer = here.installer();
  await Promise.all([installer.install(), installer.install()]);
  assert.deepEqual(here.started, ["/usr/bin/curl", "/bin/bash"]);
  assert.equal(here.read("ran"), "done\nclean\n");
  assert.ok(here.read("asked").includes(`--proto =https --proto-redir =https`) && here.read("asked").trim().endsWith(INSTALLER.posix));
  assert.equal((await find(here)).version, "2.1.400");
});

posix("what is there already stays as it is, whether it starts or not", async (t) => {
  const here = place(t, INSTALLS);
  fs.mkdirSync(path.join(here.home, ".local/bin"), { recursive: true });
  fs.writeFileSync(targetOf(here.home), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
  await here.installer().install();
  fs.rmSync(targetOf(here.home));
  fs.symlinkSync(path.join(here.home, "nowhere"), targetOf(here.home));
  await assert.rejects(here.installer().install(), { code: "claude_broken" });
  assert.deepEqual([here.read("asked"), here.read("ran"), fs.readlinkSync(targetOf(here.home))], ["", "", path.join(here.home, "nowhere")]);
});

posix("why it did not work has a code the page has words for", async (t) => {
  const cases = [
    ["nobody answers", place(t, INSTALLS, { curl: "exit 6" }), "network_unreachable"],
    ["a page instead of the installer", place(t, "<!DOCTYPE html><p>Not here</p>"), "provider_busy"],
    ["no space", place(t, "#!/bin/bash\necho 'write error: No space left on device' >&2\nexit 1\n"), "disk_full"],
    ["it says it is done and is not", place(t, "#!/bin/bash\nexit 0\n"), "provider_error"],
  ];
  for (const [name, here, code] of cases) {
    await assert.rejects(here.installer().install(), { code }, name);
    assert.equal(here.read("ran"), "", name);
  }
});

posix("one that hangs ends with everything it started", async (t) => {
  const here = place(t, `#!/bin/bash\nsleep 60 &\necho $! > "$HOME/child"\nwait\n`);
  const installer = here.installer();
  const going = installer.install();
  await until(() => here.read("child").trim());
  installer.stop();
  await assert.rejects(going, { code: "cancelled" });
  await until(() => { try { process.kill(Number(here.read("child")), 0); return false; } catch { return true; } });
  for (const slow of [place(t, "#!/bin/bash\nsleep 60\n"), place(t, INSTALLS, { curl: "sleep 60" })]) await assert.rejects(slow.installer({ limit: 300 }).install(), { code: "cancelled" });
});

/**
 * The way under Windows as far as it can be walked anywhere else: a process
 * that takes itself for one there, with a folder of the system whose
 * PowerShell and taskkill are the test's. Both note how they were called.
 */
function windows(t, script) {
  const home = tempDir(t), root = path.join(home, "Windows"), powershell = path.join(root, "System32", "WindowsPowerShell\\v1.0", "powershell.exe");
  fs.mkdirSync(path.dirname(powershell), { recursive: true });
  const tell = `printf '%s\\n' "$@" >`;
  fs.writeFileSync(powershell, `#!/bin/bash\n${tell} "$USERPROFILE/asked"\nenv > "$USERPROFILE/env"\npwd > "$USERPROFILE/folder"\n${script}\n`, { mode: 0o755 });
  // As /T does: with everything the process has started.
  fs.writeFileSync(path.join(root, "System32", "taskkill.exe"), `#!/bin/bash\n${tell} "$USERPROFILE/ended"\nkill -9 $(ps -axo pid=,ppid= | awk -v of="$2" '$2 == of { print $1 }') "$2"\n`, { mode: 0o755 });
  const page = (name) => new URL(`../../connect/${name}`, import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    Object.defineProperty(process, "platform", { value: "win32" });
    const fs = await import("node:fs");
    const { ClaudeInstaller, targetOf } = await import(${JSON.stringify(page("vendor.mjs"))});
    const home = process.env.USERPROFILE;
    const installer = new ClaudeInstaller({ home, find: async () => (fs.existsSync(targetOf(home)) ? { command: targetOf(home) } : null) });
    process.stdin.once("data", () => installer.stop());
    const code = await installer.install().then(() => "there", (error) => error.code);
    process.stdout.write(code, () => process.exit(0));
  `], { env: { PATH: process.env.PATH, SystemRoot: root, USERPROFILE: home, TEMP: fs.realpathSync(home), Anthropic_Api_Key: "secret", ANTHROPIC_API_KEY: "secret" }, stdio: ["pipe", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk) => { said += chunk; });
  const read = (name) => { try { return fs.readFileSync(path.join(home, name), "utf8").trim(); } catch { return ""; } };
  return { home, root, read, stop: () => child.stdin.write("stop"), result: new Promise((resolve) => { child.on("close", () => resolve(said)); }) };
}

posix("under Windows it is PowerShell's line of the setup page, by its full path and without the user's keys", async (t) => {
  const here = windows(t, `mkdir -p "$USERPROFILE/.local/bin"; echo new > "$USERPROFILE/.local/bin/claude.exe"`);
  assert.equal(await here.result, "there");
  // The first failure ends the line, and nobody is there to answer a question.
  assert.deepEqual(here.read("asked").split("\n"), ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; irm ${INSTALLER.win32} | iex`]);
  assert.ok(INSTALLER.win32.startsWith("https://claude.ai/"));
  const env = here.read("env");
  assert.ok(env.includes(`SystemRoot=${here.root}`) && env.includes(`USERPROFILE=${here.home}`));
  assert.doesNotMatch(env, /secret/);
  assert.match(here.read("folder"), /\/consens-claude-\w+$/);
  assert.equal(fs.existsSync(here.read("folder")), false);
  assert.equal(here.read("ended"), "");
});

posix("under Windows, too, the reason has a code the page has words for", async (t) => {
  const full = windows(t, "echo 'There is not enough space on the disk.' >&2; exit 1");
  const refused = windows(t, "echo 'irm : The remote name could not be resolved' >&2; exit 1");
  const silent = windows(t, "exit 0");
  assert.deepEqual(await Promise.all([full.result, refused.result, silent.result]), ["disk_full", "provider_error", "provider_error"]);
});

posix("under Windows it ends with everything it started", async (t) => {
  const here = windows(t, `echo $$ > "$USERPROFILE/own"; sleep 60 & echo $! > "$USERPROFILE/child"; wait`);
  await until(() => here.read("child"));
  here.stop();
  assert.equal(await here.result, "cancelled");
  assert.deepEqual(here.read("ended").split("\n"), ["/pid", here.read("own"), "/T", "/F"]);
  await until(() => { try { process.kill(Number(here.read("child")), 0); return false; } catch { return true; } });
  assert.equal(fs.existsSync(here.read("folder")), false);
});

test("only an approved browser sets it off, and the page sees how it goes", async (t) => {
  const { app, server, browser, drivers } = await granted(t);
  let end;
  const calls = [];
  drivers.claude.state = { state: "absent", detail: "", models: [] };
  drivers.claude.look = async () => ({ state: "absent", detail: drivers.claude.missed || "", account: "", plan: "", models: [], usage: [], usage_at: "" });
  drivers.claude.installer = new ClaudeInstaller({ home: tempDir(t), find: async () => null, run: () => { calls.push(1); return new Promise((resolve, reject) => { end = reject; }); } });
  await app.providers.refresh("claude");
  const address = "/providers/claude/install";
  const refused = await server.ask("POST", address, {});
  assert.deepEqual([refused.status, refused.json.code, calls.length], [403, "proof_required", 0]);
  assert.equal((await server.ask("POST", address, await browser.sign(`POST ${address}`, {}))).status, 202);
  await until(() => calls.length);
  assert.equal(app.providers.states.claude.state, "installing");
  await server.ask("POST", address, await browser.sign(`POST ${address}`, {}));
  assert.equal(calls.length, 1);
  end(Object.assign(new Error("full"), { code: "ENOSPC" }));
  await until(() => app.providers.states.claude.state === "absent");
  assert.equal(app.providers.states.claude.detail, "disk_full");
  await app.providers.refresh("claude");
  assert.equal(app.providers.states.claude.detail, "disk_full");
});

/** A home with the provider's own installation: a link to one of several versions. */
function kept(t, { settings, env = {} } = {}) {
  const home = tempDir(t), versions = path.join(home, ".local/share/claude/versions"), command = targetOf(home);
  fs.mkdirSync(versions, { recursive: true });
  fs.mkdirSync(path.dirname(command), { recursive: true });
  for (const version of ["2.1.400", "2.1.401"]) fs.writeFileSync(path.join(versions, version), version);
  const point = (version) => { fs.rmSync(command, { force: true }); fs.symlinkSync(path.join(versions, version), command); };
  point("2.1.400");
  if (settings) {
    fs.mkdirSync(path.join(home, ".claude"));
    fs.writeFileSync(path.join(home, ".claude/settings.json"), JSON.stringify(settings));
  }
  const asked = [], clock = { now: 1e12 };
  const keeper = new ClaudeKeeper({ home, env: { ANTHROPIC_API_KEY: "secret", ...env }, now: () => clock.now, ask: async (file, options) => { asked.push([file, options.env.ANTHROPIC_API_KEY]); point("2.1.401"); return { code: 0 }; } });
  return { home, command, keeper, asked, clock, program: { command, version: "2.1.400" } };
}

posix("Claude Code is asked once a day to update itself, without the user's keys", async (t) => {
  const { keeper, asked, clock, program, command } = kept(t);
  assert.deepEqual(await Promise.all([keeper.keep(program), keeper.keep(program)]), [true, true]);
  assert.deepEqual(asked, [[command, undefined]]);
  clock.now += 23 * 3600_000;
  assert.equal(await keeper.keep(program), false);
  clock.now += 2 * 3600_000;
  assert.equal(await keeper.keep(program), false, "there was nothing newer");
  assert.equal(asked.length, 2);
  // A model wanted a newer one: within the hour, and not again and again.
  keeper.hurry();
  assert.equal(await keeper.keep(program), false);
  assert.equal(asked.length, 2);
  clock.now += 3600_000;
  await keeper.keep(program);
  assert.equal(asked.length, 3);
});

posix("it stays as it is where the person or another program sees to it", async (t) => {
  for (const more of [{ settings: { env: { DISABLE_AUTOUPDATER: "1" } } }, { env: { DISABLE_UPDATES: "true" } }]) {
    const { keeper, asked, program } = kept(t, more);
    assert.equal(await keeper.keep(program), false);
    assert.equal(asked.length, 0);
  }
  const { home, keeper, asked } = kept(t);
  const brewed = path.join(home, "claude");
  fs.writeFileSync(brewed, "");
  assert.equal(await keeper.keep({ command: brewed, version: "2.1.400" }), false);
  assert.equal(await keeper.keep(null), false);
  assert.equal(asked.length, 0);
});

for (const change of ["install", "update", "legacy", "version", "link", "doctor", "slow"]) posix("signed Claude operation rechecks " + change, async t => {
  const { app, server, browser, drivers } = await granted(t);
  const home = tempDir(t);
  const command = targetOf(home), old = path.join(home, ".local/share/claude/versions/2.0.0");
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.mkdirSync(path.dirname(command), { recursive: true });
  fs.writeFileSync(old, "");
  fs.symlinkSync(old, command);
  let current = { command, version: "2.0.0", outdated: true };
  const calls = [];
  const run = async () => { calls.push(1); return { code: 1 }; };
  const driver = drivers.claude;
  driver.installer = new ClaudeInstaller({ home, run, upgrade: run, find: async () => {
    if (change === "slow") await new Promise(resolve => setTimeout(resolve, 600));
    return current;
  } });
  driver.program = { ...current };
  const target = driver.installer.offer(driver.program);
  app.providers.states.claude = { state: "error", detail: "update_required", path: command, target };
  if (change === "update") { fs.unlinkSync(command); current = null; }
  if (["version", "slow"].includes(change)) current = { ...current, version: "2.0.1" };
  if (["link", "doctor"].includes(change)) {
    fs.writeFileSync(old + "-other", "");
    fs.unlinkSync(command);
    fs.symlinkSync(old + "-other", command);
  }
  const action = change === "install" ? "install" : "update";
  const result = ["doctor", "slow"].includes(change) ? await browser.send(server, "POST /doctor/repair", { id: "claude.update", target })
    : await browser.send(server, "POST /providers/claude/install", change === "legacy" ? {} : { action, ...(action === "update" && { target }) });
  assert.deepEqual([result.status, result.json.code, calls.length], [409, "program_changed", 0]);
});

test("a Claude update offer expires and is retired when installation ownership becomes uncertain", t => {
  const installer = new ClaudeInstaller({ home: tempDir(t) });
  const program = {};
  installer.identify = () => "recognized";
  const first = installer.offer(program);
  assert.equal(installer.offer(program), first);
  installer.identify = () => null;
  assert.equal(installer.offer({}), undefined);
  installer.identify = () => "recognized";
  const next = installer.offer(program);
  assert.notEqual(next, first);
  t.mock.method(Date, "now", () => installer.offerFor.until);
  assert.equal(installer.matches(program, next), false);
  assert.notEqual(installer.offer(program), next);
});

for (const doctor of [false, true]) posix("a Claude update follows the selected installation through a status refresh " + doctor, async t => {
  const { app, server, browser, paths } = await granted(t);
  const { RealClaude } = await import("../../connect/providers/index.mjs");
  const home = tempDir(t), command = path.join(home, "claude"), calls = [];
  function select(name) {
    const file = path.join(home, name, "Caskroom/claude-code/2.0.0/claude");
    const manager = path.join(home, name, "bin/brew");
    for (const one of [file, manager]) {
      fs.mkdirSync(path.dirname(one), { recursive: true });
      fs.writeFileSync(one, "");
    }
    fs.rmSync(command, { force: true });
    fs.symlinkSync(file, command);
    return manager;
  }
  select("first");
  const find = async () => ({ command, version: "2.0.0", outdated: true });
  const driver = app.providers.drivers.claude = new RealClaude({ paths, find });
  driver.installer = new ClaudeInstaller({ home, find, upgrade: async file => { calls.push(file); return { code: 1 }; } });
  const refresh = async () => {
    await app.providers.refresh("claude");
    return doctor ? (await server.ask("GET", "/doctor?id=claude.version")).json.checks[0].target : app.providers.shown().claude.target;
  };
  const submit = target => doctor ? browser.send(server, "POST /doctor/repair", { id: "claude.update", target })
    : browser.send(server, "POST /providers/claude/install", { action: "update", target });
  const first = await refresh();
  const manager = select("second");
  const second = await refresh();
  for (const target of [first, undefined]) {
    const result = await submit(target);
    assert.deepEqual([result.status, result.json.code, calls], [409, "program_changed", []]);
  }
  assert.match(second, /^[a-f0-9]{32}$/);
  assert.notEqual(first, second);
  assert.equal((await submit(second)).status, doctor ? 200 : 202);
  assert.deepEqual(calls, [manager]);
});
