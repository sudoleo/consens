import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

import { ClaudeSignIn, canShowClaude, openClaudeWindow } from "../../connect/claude_window.mjs";
import { tempDir, until } from "./helpers.mjs";

test("no terminal launch over SSH, on a server or in a different desktop session", () => {
  for (const platform of ["darwin", "win32"]) {
    assert.equal(canShowClaude({ SSH_CONNECTION: "remote" }, platform), false);
    assert.equal(canShowClaude({ SSH_TTY: "/dev/pty" }, platform), false);
  }
  assert.equal(canShowClaude({}, "linux"), false);
  assert.equal(canShowClaude({ SESSIONNAME: "Services" }, "win32"), false);
});

function computer(t) {
  const started = [], finished = Promise.withResolvers(), check = Promise.withResolvers();
  let refreshed = 0;
  const signIn = new ClaudeSignIn({
    available: true, unsigned: () => check.promise,
    open: async (command, { signal }) => {
      started.push(command);
      signal.addEventListener("abort", finished.resolve, { once: true });
      return { finished: finished.promise };
    },
  });
  const program = { command: "/path chosen locally/claude" };
  const claude = { program, signIn, find: async () => program };
  const plans = { allowed: ["claude"], drivers: { claude }, states: { claude: { state: "signed_out", detail: "signed_out" } },
    refresh: async () => { refreshed++; } };
  t.after(() => signIn.stop());
  return { started, finished, check, signIn, plans, refreshes: () => refreshed, press: () => signIn.serve(plans) };
}

test("a second tab cannot start another login, even during the fresh status check", async t => {
  const { started, finished, check, signIn, press, refreshes } = computer(t);
  const first = press();
  assert.equal(await press(), "busy");
  assert.deepEqual(started, []);
  check.resolve(true);
  assert.equal(await first, "opened");
  assert.equal(await press(), "busy");
  assert.deepEqual(started, ["/path chosen locally/claude"]);
  finished.resolve();
  await until(() => !signIn.ending && refreshes() === 1);
  assert.equal(await press(), "opened");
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
    const file = path.join(path.dirname(args.at(-1)), "login.cjs");
    assert.ok(fs.existsSync(file));
    return spawn(process.execPath, [file], options);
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
      const file = platform === "win32" ? options.env.CONSENS_SCRIPT : path.join(path.dirname(args.at(-1)), "login.cjs");
      if (platform === "win32") {
        assert.deepEqual(args, ["/d", "/v:off", "/s", "/c", 'start "" "%CONSENS_NODE%" "%CONSENS_SCRIPT%"']);
        assert.equal(options.windowsVerbatimArguments, true);
        assert.equal(options.windowsHide, true);
        assert.ok(!args.at(-1).includes(file));
        assert.equal(options.env.CONSENS_NODE, process.execPath);
      }
      const code = fs.readFileSync(file, "utf8");
      assert.match(code, /Bei Claude anmelden/);
      assert.match(code, /öffnet sich von selbst/);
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
  assert.equal(await press(), "opened");
  finished.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshes(), 0);
  old.resolve();
  await until(() => refreshes() === 1);
});
