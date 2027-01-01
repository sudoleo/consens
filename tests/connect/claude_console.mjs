/** A real window, never a real Claude installation. Run explicitly on a Mac or a Windows runner. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openClaudeWindow } from "../../connect/claude_window.mjs";

assert.ok(["darwin", "win32"].includes(process.platform));
if (process.argv[2] === "background") {
  assert.ok(!process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consens-test-"));
const output = path.join(dir, "started.json");
const tool = path.join(dir, "Grüße O'Brien ‘$HOME’ & (Test)", "@anthropic-ai", "claude-code", "cli.js");
try {
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.writeFileSync(tool, `
    const fs = require("node:fs");
    console.log("consens · Testfenster · Keine Anmeldung. Dieses Programm endet von selbst.");
    fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify({
      args: process.argv.slice(2), tty: [process.stdin.isTTY, process.stdout.isTTY, process.stderr.isTTY],
      profile: require("node:os").homedir() === ${JSON.stringify(os.homedir())},
      clean: !process.env.CLAUDE_CONFIG_DIR && !process.env.ANTHROPIC_API_KEY
    }));
    setTimeout(() => {}, 2500);
  `);
  const signal = AbortSignal.timeout(25000);
  const window = await openClaudeWindow(tool, { signal, dir, env: { ...process.env, CLAUDE_CONFIG_DIR: "wrong", ANTHROPIC_API_KEY: "placeholder" } });
  assert.ok(window, "no terminal confirmed the launch");
  await window.finished;
  assert.ok(!signal.aborted);
  assert.deepEqual(JSON.parse(fs.readFileSync(output)), { args: ["auth", "login"], tty: [true, true, true], profile: true, clean: true });
  assert.equal(fs.readdirSync(dir).length, 2, "launch files remain");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (process.argv[2] !== "background") {
  console.log("Terminal with stdin, stdout and stderr, profile, arguments and cleanup OK");
  const child = spawn(process.execPath, [process.argv[1], "background"], {
    stdio: "ignore", detached: process.platform !== "win32", windowsHide: true,
  });
  assert.deepEqual(await once(child, "exit"), [0, null], "launch without a controlling terminal");
  console.log("Background launch OK");
}
