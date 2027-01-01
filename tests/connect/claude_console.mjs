/** A real window, never a real Claude installation. Run explicitly on a Mac or a Windows runner. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { openClaudeWindow } from "../../connect/claude_window.mjs";
import { lives } from "../../connect/process.mjs";

assert.ok(["darwin", "win32"].includes(process.platform));
const mode = process.argv[2] || "success";
if (mode === "background") assert.ok(!process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consens-test-"));
const output = path.join(dir, "started.json");
const tool = path.join(dir, "Grüße O'Brien ‘$HOME’ & (Test)" + (process.platform === "win32" ? "" : ' "x"'), "@anthropic-ai", "claude-code", "cli.js");
try {
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.writeFileSync(tool, `
    const fs = require("node:fs"), net = require("node:net");
    const mode = ${JSON.stringify(mode)};
    const report = result => fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify({
      pid: process.pid, result, args: process.argv.slice(2), tty: [process.stdin.isTTY, process.stdout.isTTY, process.stderr.isTTY],
      profile: require("node:os").homedir() === ${JSON.stringify(os.homedir())},
      clean: !process.env.CLAUDE_CONFIG_DIR && !process.env.ANTHROPIC_API_KEY
    }));
    console.log("Testfenster · Keine Anmeldung · " + mode);
    if (mode === "manual") {
      console.log("Nur ein Test. Bitte die Eingabetaste drücken.");
      process.stdin.once("data", () => { report("input"); process.stdin.pause(); });
    } else if (mode === "cancel") {
      report("waiting");
      setTimeout(() => process.exit(1), 30000);
    } else if (mode === "error") {
      console.error("Testfehler beim Speichern. Es wurden keine Daten geändert.");
      report("failed");
      setTimeout(() => process.exit(1), 2000);
    } else {
      const listener = net.createServer(socket => {
        socket.end();
        listener.close();
        report("callback");
        setTimeout(() => {}, 2500);
      });
      listener.listen(0, "127.0.0.1", () => net.connect(listener.address().port, "127.0.0.1").end());
    }
  `);
  const abort = new AbortController();
  const expired = AbortSignal.timeout(mode === "manual" ? 60000 : 25000);
  const signal = AbortSignal.any([expired, abort.signal]);
  // Hosted Windows workers have no visible desktop to inspect after a failure.
  // Report only the test wrapper's own progress, never a program's output.
  const diagnostic = path.join(path.dirname(tool), "terminal.jsonl");
  let launcher = "not started";
  function start(command, args, options) {
    const script = options.env.CONSENS_SCRIPT;
    if (script) {
      const probe = `
        const note = mark => require("node:fs").appendFileSync(${JSON.stringify(diagnostic)}, JSON.stringify(mark) + "\\n");
        note("entered");
        process.on("uncaughtExceptionMonitor", error => note(["error", error.name, error.code, error.syscall]));
        process.on("exit", code => note(["exit", code]));
        note(["tty", !!process.stdin.isTTY, !!process.stdout.isTTY, !!process.stderr.isTTY]);
        try { process.kill(${process.pid}, 0); note("parent alive"); } catch (error) { note(error.code); }
      `;
      fs.writeFileSync(script, probe + fs.readFileSync(script, "utf8"));
    }
    const child = spawn(command, args, options);
    launcher = "started";
    child.once("exit", code => { launcher = code; });
    return child;
  }
  const window = await openClaudeWindow(tool, { signal, dir, start, env: { ...process.env, LANG: "de_DE.UTF-8", CLAUDE_CONFIG_DIR: "wrong", ANTHROPIC_API_KEY: "placeholder" } });
  if (!window) console.error({ launcher, runner: fs.existsSync(diagnostic) ? fs.readFileSync(diagnostic, "utf8") : "not entered" });
  assert.ok(window, "no terminal confirmed the launch");
  if (mode === "cancel") {
    while (!fs.existsSync(output) && !signal.aborted) await sleep(20);
    await sleep(1800);
    abort.abort();
  }
  await window.finished;
  assert.ok(!expired.aborted);
  const { pid, ...observed } = JSON.parse(fs.readFileSync(output));
  const result = ({ manual: "input", error: "failed", cancel: "waiting" })[mode] || "callback";
  assert.deepEqual(observed, { result, args: ["auth", "login"], tty: [true, true, true], profile: true, clean: true });
  for (let i = 0; i < 80 && lives(pid); i++) await sleep(25);
  assert.ok(!lives(pid), "child process remained after the window finished");
  assert.equal(fs.readdirSync(dir).length, 2, "launch files remain");
  console.log(mode + " OK");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (!process.argv[2]) {
  const child = spawn(process.execPath, [process.argv[1], "background"], {
    stdio: "ignore", detached: process.platform !== "win32", windowsHide: true,
  });
  assert.deepEqual(await once(child, "exit"), [0, null], "launch without a controlling terminal");
  console.log("Background launch OK");
}
