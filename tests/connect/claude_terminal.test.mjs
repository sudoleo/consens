import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

import { activeConsole, ClaudeSignIn, canShowClaude, openClaudeWindow, runClaudeTerminal } from "../../connect/claude_window.mjs";
import { POWERSHELL } from "../../connect/process.mjs";
import { Computer } from "../../connect/computer.mjs";
import { tempDir, until } from "./helpers.mjs";

test("no terminal launch over SSH, on a server or in a different desktop session", () => {
  for (const platform of ["darwin", "win32"]) {
    assert.equal(canShowClaude({ SSH_CONNECTION: "remote" }, platform), false);
    assert.equal(canShowClaude({ SSH_TTY: "/dev/pty" }, platform), false);
  }
  assert.equal(canShowClaude({}, "linux"), false);
  assert.equal(canShowClaude({ SESSIONNAME: "Services" }, "win32"), false);
});

function computer(t, seat = async () => true) {
  const dir = tempDir();
  const started = [], said = [], finished = Promise.withResolvers(), check = Promise.withResolvers();
  let refreshed = 0;
  const signIn = new ClaudeSignIn({
    dir, seat, available: true, unsigned: () => check.promise,
    open: async (command, { signal, beforeLaunch }) => {
      if (!await beforeLaunch()) return null;
      started.push(command);
      signal.addEventListener("abort", finished.resolve, { once: true });
      return { finished: finished.promise };
    },
  });
  const program = { command: "/path chosen locally/claude" };
  const claude = { program, signIn, find: async () => program };
  const plans = { allowed: ["claude"], drivers: { claude }, states: { claude: { state: "signed_out", detail: "signed_out" } },
    refresh: async () => { refreshed++; }, set: () => { if (signIn.attempt) said.push(signIn.attempt.window); } };
  t.after(() => signIn.stop());
  return { dir, started, said, finished, check, signIn, plans, refreshes: () => refreshed, press: () => signIn.serve(plans) };
}

test("a second tab cannot start another login, even during the fresh status check", async t => {
  const { started, said, finished, check, signIn, press, refreshes } = computer(t);
  const first = press();
  assert.equal(await press(), "opening");
  assert.deepEqual(started, []);
  check.resolve(true);
  assert.equal(await first, "open");
  assert.equal(await press(), "open");
  assert.deepEqual(started, ["/path chosen locally/claude"]);
  finished.resolve();
  await until(() => !signIn.ending && refreshes() === 1);
  assert.deepEqual(said, ["opening", "open", "closed"]);
  assert.equal(await press(), "open");
});

test("a start that fails is told to everybody who waits for it, and each has a later time than the one before", async t => {
  let here = false;
  const { said, check, signIn, press } = computer(t, async () => here);
  const first = press();
  assert.equal(await press(), "opening");
  const { at } = signIn.attempt;
  check.resolve(true);
  assert.equal(await first, "locked");
  assert.deepEqual(said, ["opening", "locked"]);
  assert.equal(signIn.attempt.at, at);
  here = true;
  assert.equal(await press(), "open");
  assert.ok(signIn.attempt.at > at);
});

for (const why of ["signed in", "free", "unknown", "different installation", "revoked", "stopped"]) test("no login if " + why, async t => {
  const { started, check, signIn, press, plans } = computer(t);
  if (why === "free") plans.states.claude.detail = "claude_free";
  if (why === "unknown") plans.states.claude.detail = "claude_plan_unknown";
  if (why === "different installation") plans.drivers.claude.find = async () => ({ command: "/other" });
  const pending = press();
  if (why === "revoked") plans.allowed = [];
  if (why === "stopped") signIn.stop();
  check.resolve(why !== "signed in");
  await pending;
  assert.deepEqual(started, []);
});

test("a launcher returning success without a terminal never starts sign-in", async () => {
  const dir = tempDir(), marker = path.join(dir, "must-not-run");
  const tool = path.join(dir, "fake", "@anthropic-ai", "claude-code", "cli.js");
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.writeFileSync(tool, 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "bad")');
  const start = (_, args, options) => {
    assert.equal(options.stdio, "ignore");
    const folder = path.dirname(args.at(-1));
    return spawn(process.execPath, [path.resolve("connect/cli.mjs"), "--claude-terminal", folder], options);
  };
  assert.equal(await openClaudeWindow(tool, { dir, platform: "darwin", start, timeout: 500 }), null);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readdirSync(dir), ["fake"]);
});

test("a refused or delayed launcher leaves no script, and its paths stay local", async () => {
  for (const platform of ["darwin", "win32"]) {
    const dir = tempDir();
    let count = 0;
    const start = (command, args, options) => {
      count++;
      assert.equal(options.stdio, "ignore");
      assert.ok(!args.join(" ").includes("Claude's"));
      if (platform === "darwin" && process.platform !== "win32") {
        assert.equal(command, "/usr/bin/open");
        const file = args.at(-1);
        assert.equal(fs.statSync(file).mode & 0o077, 0);
        assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0);
        assert.ok(!fs.readFileSync(file, "utf8").includes("private-value"));
      }
      return spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    };
    const tool = path.join(dir, "Claude's $(false) Ü");
    assert.equal(await openClaudeWindow(tool, { dir, platform, start, env: { ANTHROPIC_API_KEY: "private-value" }, timeout: 120 }), null);
    assert.equal(count, 1);
    await sleep(20);
    assert.deepEqual(fs.readdirSync(dir), []);
  }
});

test("the visible terminal has its own title, an automatic browser hint and no redirected streams", async () => {
  for (const platform of ["darwin", "win32"]) {
    const dir = tempDir();
    const start = (_, args, options) => {
      if (platform === "win32") {
        assert.deepEqual(args, ["/d", "/v:off", "/s", "/c", 'start "" "%CONSENS_NODE%" "%CONSENS_ENTRY%" --claude-terminal "%CONSENS_JOB%"']);
        assert.equal(options.windowsVerbatimArguments, true);
        assert.equal(options.windowsHide, true);
        assert.equal(options.env.CONSENS_ENTRY, path.resolve("connect/cli.mjs"));
        assert.equal(options.env.CONSENS_NODE, process.execPath);
      }
      const code = runClaudeTerminal.toString();
      assert.match(code, /Bei Claude anmelden/);
      assert.ok(code.includes("consens · Melde dich im Browser bei Claude an. Falls kein Tab erscheint, öffne den Link hier im Fenster."));
      assert.ok(code.includes("consens · Sign in to Claude in your browser. If no tab opens, use the link in this window."));
      assert.ok(code.includes("Du kannst dieses Fenster schließen. In consens siehst du, ob die Anmeldung geklappt hat."));
      assert.ok(code.includes("You can close this window. Check consens to see if you’re signed in."));
      assert.match(code, /stdio: "inherit"/);
      assert.doesNotMatch(code, /https?:|\.stdout\.on|\.stderr\.on|\.stdin\.on/);
      return spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    };
    assert.equal(await openClaudeWindow("local", { platform, dir, start, env: { LANG: "de_DE.UTF-8" }, timeout: 100 }), null);
  }
});

test("after a window ends the status is checked, even if a stale check was in flight", async t => {
  const { check, finished, press, plans, refreshes } = computer(t);
  const old = Promise.withResolvers();
  plans.looking = { claude: old.promise };
  check.resolve(true);
  assert.equal(await press(), "open");
  finished.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshes(), 0);
  old.resolve();
  await until(() => refreshes() === 1);
});

function desktop(dir) {
  const pc = new Computer({ dir, platform: "darwin", run: async () => ({ code: 0 }) });
  pc.start = async () => {};
  pc.send = async () => "sent";
  return pc;
}

for (const how of ["finish", "abort", "crash"]) test("a Claude terminal excludes computer use until " + how, async t => {
  const { dir, check, finished, press, signIn } = computer(t);
  const pc = desktop(dir);
  check.resolve(true);
  assert.equal(await press(), "open");
  await assert.rejects(pc.ask("screen", {}), { code: "persons" });
  await assert.rejects(pc.open({ app: "Calculator" }), { code: "persons" });
  if (how === "abort") signIn.stop();
  else if (how === "crash") finished.reject(new Error("gone"));
  else finished.resolve();
  await until(() => !signIn.ending);
  assert.equal(await pc.ask("screen", {}), "sent");
});

test("a computer action already underway keeps the terminal closed", async t => {
  const { dir, check, started, press } = computer(t);
  const pc = desktop(dir);
  const active = Promise.withResolvers();
  pc.send = () => active.promise;
  const using = pc.ask("screen", {});
  check.resolve(true);
  assert.equal(await press(), "computer_busy");
  assert.deepEqual(started, []);
  active.resolve();
  await using;
  assert.equal(await press(), "open");
});

test("the session is checked again after the account lookup on every click", async t => {
  let here = false;
  const { check, started, press } = computer(t, async () => here);
  check.resolve(true);
  assert.equal(await press(), "locked");
  assert.deepEqual(started, []);
  here = true;
  assert.equal(await press(), "open");
});

for (const platform of ["darwin", "win32"]) test("only a private launch request, no temporary Node program on " + platform, async () => {
  const dir = tempDir();
  let examined = false;
  const start = (_, args, options) => {
    const folder = path.join(dir, fs.readdirSync(dir)[0]);
    assert.deepEqual(fs.readdirSync(folder).sort(), platform === "win32" ? ["login.json"] : ["Claude.command", "login.json"]);
    const job = path.join(folder, "login.json");
    if (process.platform !== "win32") assert.equal(fs.statSync(job).mode & 0o077, 0);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(job))).sort(), ["command", "german", "parent"]);
    assert.ok(!options.env.CONSENS_SCRIPT);
    examined = true;
    return spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  };
  assert.equal(await openClaudeWindow("local", { platform, dir, start, timeout: 100 }), null);
  assert.ok(examined);
  assert.deepEqual(fs.readdirSync(dir), []);
});

for (const platform of ["darwin", "win32"]) test("only the active unlocked console on " + platform, async () => {
  for (const [code, stdout, expected] of [[0, "local\r\n", true], [0, "", false], [1, "local", false]]) {
    assert.equal(await activeConsole(platform, async (command, args) => {
      assert.match(args.at(-1), platform === "darwin" ? /CGSSessionScreenIsLocked/ : /OpenInputDesktop/);
      return { code, stdout };
    }), expected);
  }
});

test("Windows protects the folder and launch data for this account alone", { skip: process.platform !== "win32" }, async () => {
  const dir = tempDir();
  let examined = false;
  const start = (_, args, { env: { CONSENS_JOB } }) => {
    // Inspect both objects independently after login.json is created.
    const testAcl = String.raw`
      $ErrorActionPreference = 'Stop'
      try {
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $dir = [IO.DirectoryInfo]::new($env:CONSENS_JOB)
        $file = [IO.FileInfo]::new([IO.Path]::Combine($dir.FullName, 'login.json'))
        if (!$dir.Exists -or !$file.Exists) { exit 30 }
        $n = 0
        foreach ($item in @($dir, $file)) {
          $n += 10
          $acl = $item.GetAccessControl()
          if ($n -eq 10 -and !$acl.AreAccessRulesProtected) { exit ($n + 1) }
          $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
          if ($rules.Count -ne 1) { exit ($n + 2) }
          if ($rules[0].IdentityReference.Value -ne $me.Value) { exit ($n + 3) }
          if ($rules[0].AccessControlType -ne 'Allow') { exit ($n + 4) }
        }
      } catch {
        [Console]::WriteLine($_.Exception.GetType().Name)
        [Console]::WriteLine($_.InvocationInfo.ScriptLineNumber)
        exit 31
      }
      exit 0`;
    const result = spawnSync(POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", testAcl],
      { env: { ...process.env, CONSENS_JOB }, windowsHide: true, timeout: 15000, encoding: "utf8" });
    const diagnostic = result.stdout?.trim();
    if (result.status === 31 && /^[a-z]+Exception\s+[0-9]+$/i.test(diagnostic)) assert.fail(diagnostic);
    assert.equal(result.status, 0, "private folder and file permissions");
    examined = true;
    return spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  };
  assert.equal(await openClaudeWindow("local", { dir, start, timeout: 100 }), null);
  assert.ok(examined);
});

test("the prompt owner also protects a whole turn between native calls", async t => {
  const { dir, check, press, signIn, finished } = computer(t);
  const pc = desktop(dir);
  const release = pc.reserve();
  assert.equal(await pc.ask("screen", {}), "sent");
  check.resolve(true);
  assert.equal(await press(), "computer_busy");
  release();
  assert.equal(await press(), "open");
  assert.throws(() => desktop(dir).reserve(), { code: "persons" });
  finished.resolve();
  await until(() => !signIn.ending);
  assert.equal(await desktop(dir).ask("screen", {}), "sent");
});

test("a previous owner that stopped without releasing cannot occupy the desktop", async t => {
  const { dir, check, press } = computer(t);
  const child = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
  assert.equal(child.status, 0);
  const marker = path.join(dir, "prompt.json");
  fs.writeFileSync(marker, String(child.pid));
  assert.equal(await desktop(dir).ask("screen", {}), "sent");
  fs.writeFileSync(marker, String(-child.pid));
  check.resolve(true);
  assert.equal(await press(), "open");
});

test("a session that changes while preparing the launch creates no window", async () => {
  let opened = false;
  const dir = tempDir();
  const window = await openClaudeWindow("local", {
    dir, beforeLaunch: async () => false, start() { opened = true; },
  });
  assert.equal(window, null);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(opened, false);
});

test("the Windows seat check terminates even on a worker without a desktop", { skip: process.platform !== "win32" }, async () => {
  const { run } = await import("../../connect/process.mjs");
  const present = await activeConsole("win32", async (...args) => {
    const answer = await run(...args);
    assert.equal(answer.code, 0, "could not query the interactive Windows session");
    return answer;
  });
  assert.equal(typeof present, "boolean");
});
