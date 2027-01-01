import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { childEnv } from "./policy.mjs";
import { language } from "./text.mjs";
import { lives, POWERSHELL } from "./process.mjs";
import { claudeLaunch, claudeSignedOut } from "./providers/claude.mjs";

export function canShowClaude(env = process.env, platform = process.platform) {
  if (env.SSH_TTY || env.SSH_CONNECTION || env.SSH_CLIENT) return false;
  if (platform === "win32") return env.SESSIONNAME?.toLowerCase() !== "services";
  if (platform !== "darwin") return false;
  try { return fs.statSync("/dev/console").uid === process.getuid(); } catch { return false; }
}

// The terminal, not the service, must own all three streams. The two files tell
// Connect only that a real terminal started Claude Code and when it is done.
const runner = String.raw`
const fs = require("node:fs"), path = require("node:path");
const file = name => path.join(__dirname, name);
fs.unlinkSync(__filename);
if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) process.exit(1);
const [command, args, parent, title, words] = job;
const alive = () => {
  try { process.kill(parent, 0); return fs.existsSync(__dirname); } catch { return false; }
};
if (!alive()) process.exit(1);
if (process.platform === "win32") process.title = title;
else process.stdout.write("\x1b[2J\x1b[H\x1b]0;" + title + "\x07");
console.log(words);
const child = require("node:child_process").spawn(command, args, { stdio: "inherit", cwd: require("node:os").tmpdir() });
function stop() { if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); }
for (const name of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(name, stop);
const watch = setInterval(() => { if (!alive()) stop(); }, 250);
child.once("spawn", () => {
  try { fs.writeFileSync(file("started"), String(process.pid), { flag: "wx", mode: 0o600 }); }
  catch { stop(); }
});
child.once("error", () => process.exit(1));
child.once("exit", code => {
  clearInterval(watch);
  try { fs.writeFileSync(file("done"), "", { flag: "wx", mode: 0o600 }); } catch {}
  process.exitCode = code ?? 1;
});
`;

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

// A background task can have all three standard handles redirected. Request a
// new console explicitly, without transferring any of those handles to Node.
// Only fixed source goes through PowerShell. Both paths are local file names.
const WINDOWS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SignInConsole {
    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, bytes;
        public IntPtr data, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public int pid, tid;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string exe, StringBuilder line, IntPtr process, IntPtr thread,
        bool inherit, int flags, IntPtr env, string cwd, ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    public static bool Open(string node, string script) {
        const int CREATE_NEW_CONSOLE = 0x10;
        var startup = new Startup { size = Marshal.SizeOf(typeof(Startup)), flags = 1, show = 1 };
        var line = new StringBuilder("\"" + node + "\" \"" + script + "\"");
        ProcessInfo info;
        if (!CreateProcessW(node, line, IntPtr.Zero, IntPtr.Zero, false, CREATE_NEW_CONSOLE,
                IntPtr.Zero, null, ref startup, out info)) return false;
        CloseHandle(info.thread);
        CloseHandle(info.process);
        return true;
    }
}
'@
if (![SignInConsole]::Open($env:CONSENS_NODE, $env:CONSENS_SCRIPT)) { exit 1 }
`;

function launch(dir, script, platform, env, start) {
  const options = { cwd: os.tmpdir(), env: childEnv(env), stdio: "ignore", windowsHide: true };
  if (platform === "win32") {
    options.env.CONSENS_NODE = process.execPath;
    options.env.CONSENS_SCRIPT = script;
    return start(POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS], options);
  }
  // Terminal runs the user's shell first. A different CLAUDE_CONFIG_DIR, key or
  // NODE_OPTIONS from that shell must not change who signs in or what runs.
  const file = path.join(dir, "Claude.command");
  const home = quote(env.HOME || os.homedir());
  const line = `exec /usr/bin/env -i HOME=${home} USER="$USER" LOGNAME="$LOGNAME" PATH="$PATH" LANG="$LANG" TERM="$TERM" TMPDIR="$TMPDIR" ${quote(process.execPath)} ${quote(script)}`;
  fs.writeFileSync(file, '#!/bin/sh\n/bin/rm "$0" || exit 1\n' + line + "\n", { flag: "wx", mode: 0o700 });
  return start("/usr/bin/open", ["-a", "/System/Applications/Utilities/Terminal.app", file], options);
}

export async function openClaudeWindow(command, { signal, platform = process.platform, env = process.env, start = spawn, dir = os.tmpdir(), timeout = 10000 } = {}) {
  const folder = fs.mkdtempSync(path.join(dir, "consens-claude-"));
  const file = name => path.join(folder, name);
  const clean = () => {
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still closing */ }
  };
  let opened = false;
  try {
    const german = language(env) === "de";
    const job = [...claudeLaunch(command, ["auth", "login"]), process.pid,
      german ? "Bei Claude anmelden" : "Sign in to Claude",
      german ? "consens · Die Anmeldeseite öffnet sich von selbst im Browser." : "consens · The sign-in page opens automatically in your browser."];
    fs.writeFileSync(file("login.cjs"), "const job = " + JSON.stringify(job) + ";\n" + runner, { flag: "wx", mode: 0o600 });
    const launcher = launch(folder, file("login.cjs"), platform, env, start);
    let failed = false;
    launcher.once("error", () => { failed = true; });
    launcher.once("exit", code => { failed = code !== 0; });
    for (const end = Date.now() + timeout; !failed && !signal?.aborted && Date.now() < end;) {
      if (fs.existsSync(file("started"))) {
        const pid = Number(fs.readFileSync(file("started"), "utf8"));
        if (pid > 0) {
          opened = true;
          return { finished: (async () => {
            while (!signal?.aborted && !fs.existsSync(file("done")) && lives(pid)) await sleep(250);
          })().finally(clean) };
        }
      }
      await sleep(50);
    }
    return null;
  } finally {
    if (!opened) clean();
  }
}

export class ClaudeSignIn {
  constructor({ available = canShowClaude(), unsigned = claudeSignedOut, open = openClaudeWindow } = {}) {
    Object.assign(this, { available, unsigned, open });
  }

  async serve(providers) {
    if (this.ending) return "busy";
    const { claude } = providers.drivers;
    const { state, detail } = providers.states.claude;
    const command = claude.program?.command;
    if (!this.available || !command || !providers.allowed.includes("claude") || state !== "signed_out"
        || !["signed_out", "login_expired", ""].includes(detail)) return "unavailable";
    const ending = this.ending = new AbortController();
    const active = () => !ending.signal.aborted && providers.allowed.includes("claude");
    let window;
    try {
      // The terminal or another tab can have finished since the dialog was drawn.
      const current = await claude.find({ hint: command });
      if (!active() || current?.command !== command || current.outdated || !await this.unsigned(command)
          || !active() || claude.program?.command !== command || providers.states.claude.state !== "signed_out") return "unavailable";
      window = await this.open(command, { signal: ending.signal });
      if (window) this.ended = 0;
      return window ? "opened" : "unavailable";
    } catch {
      return "unavailable";
    } finally {
      const finish = async () => {
        try {
          if (window) this.ended = Date.now();
          // A status request already in flight can predate the final keychain write.
          if (providers.looking?.claude) await providers.looking.claude;
          if (!providers.stopped && providers.allowed.includes("claude")) await providers.refresh("claude", { afterSetup: true });
        } finally {
          if (this.ending === ending) this.ending = null;
        }
      };
      if (window) {
        const timer = setTimeout(() => ending.abort(), 10 * 60_000);
        timer.unref();
        window.finished.finally(() => clearTimeout(timer)).then(finish, finish).catch(() => {});
      } else await finish();
    }
  }

  stop() { this.ending?.abort(); }
}
