import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { registerPrompt } from "./local_prompt.mjs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { childEnv } from "./policy.mjs";
import { language } from "./text.mjs";
import { lives, system, POWERSHELL, run } from "./process.mjs";
import { claudeLaunch, claudeSignedOut } from "./providers/claude.mjs";

export function canShowClaude(env = process.env, platform = process.platform) {
  if (env.SSH_TTY || env.SSH_CONNECTION || env.SSH_CLIENT) return false;
  if (platform === "win32") return env.SESSIONNAME?.toLowerCase() !== "services";
  if (platform !== "darwin") return false;
  try { return fs.statSync("/dev/console").uid === process.getuid(); } catch { return false; }
}

// Check the interactive console at the point of opening. Neither check
// sends events to the desktop or reads the contents of another window.
const macSeat = String.raw`ObjC.import("CoreGraphics");
ObjC.import("Security");
ObjC.bindFunction("CGSessionCopyCurrentDictionary", ["id", []]);
ObjC.bindFunction("SessionGetInfo", ["int", ["unsigned int", "unsigned int *", "unsigned int *"]]);
function consoleSession() {
  const d = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary());
  const id = Ref(), flags = Ref();
  return $.SessionGetInfo(0xffffffff, id, flags) === 0 && !(flags[0] & 0x1000)
    && d && d.kCGSSessionOnConsoleKey === true && d.kCGSessionLoginDoneKey === true
    && !d.CGSSessionScreenIsLocked && !d.CGSSessionScreenIsShared && !d.kCGSSessionIsRemote;
}
function run() { return consoleSession() ? "local" : ""; }`;
const windowsSeat = String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 0 }
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LocalSeat {
  [DllImport("kernel32")] static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("user32")] static extern int GetSystemMetrics(int i);
  [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint f, bool inherit, uint access);
  [DllImport("user32")] static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder s, int size, out int used);
  public static bool Active(int id) {
    if (id != WTSGetActiveConsoleSessionId() || GetSystemMetrics(0x1000) != 0 || GetSystemMetrics(0x2001) != 0) return false;
    var desk = OpenInputDesktop(0,false,1);
    if (desk == IntPtr.Zero) return false;
    try {
      int used;
      var name = new StringBuilder(128);
      return GetUserObjectInformation(desk,2,name,256,out used) && name.ToString() == "Default";
    } finally { CloseDesktop(desk); }
  }
}
'@
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
if ([LocalSeat]::Active($session)) { "local" }`;

export async function activeConsole(platform = process.platform, execute = run) {
  const local = platform === "win32" ? [POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsSeat]]
    : ["/usr/bin/osascript", ["-l", "JavaScript", "-e", macSeat]];
  // Windows PowerShell needs its normal system environment to initialize.
  // This fixed check runs separately from the terminal and never launches Claude.
  // A cold Windows session also compiles the desktop query on this call.
  const answer = await execute(...local, { timeout: platform === "win32" ? 15000 : 5000 });
  return answer.code === 0 && answer.stdout.trim() === "local";
}

// The interactive child uses the installation that Connect found. No program
// output passes through the worker, even if the terminal requests a code.
export async function runClaudeTerminal(dir) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY
      || !dir || !path.isAbsolute(dir) || !/^consens-claude-[\w-]+$/.test(path.basename(dir))) return 1;
  const file = name => path.join(dir, name);
  try {
    const { command, parent, german } = JSON.parse(fs.readFileSync(file("login.json"), "utf8"));
    fs.unlinkSync(file("login.json"));
    const alive = () => lives(parent) && fs.existsSync(dir) && !fs.existsSync(file("stop"));
    if (!Number.isSafeInteger(parent) || parent < 1 || !path.isAbsolute(command) || !alive()) return 1;
    const title = german ? "Bei Claude anmelden" : "Sign in to Claude";
    if (process.platform === "win32") process.title = title;
    else process.stdout.write("\x1b[2J\x1b[H\x1b]0;" + title + "\x07");
    console.log(german ? "consens · Melde dich im Browser bei Claude an. Falls kein Tab erscheint, öffne den Link hier im Fenster."
      : "consens · Sign in to Claude in your browser. If no tab opens, use the link in this window.");
    const child = spawn(...claudeLaunch(command, ["auth", "login"]), {
      stdio: "inherit", cwd: os.tmpdir(), env: childEnv(),
    });
    const stop = () => { if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); };
    for (const name of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(name, stop);
    const watch = setInterval(() => { if (!alive()) stop(); }, 150);
    const marker = (name, value) => fs.writeFileSync(file(name), value, { flag: "wx", mode: 0o600 });
    const result = await new Promise(resolve => {
      child.once("spawn", () => {
        try { marker("started", String(process.pid)); }
        catch { stop(); }
      });
      child.once("error", () => resolve(1));
      child.once("exit", code => resolve(code ?? 1));
    });
    clearInterval(watch);
    console.log(german ? "Du kannst dieses Fenster schließen. In consens siehst du, ob die Anmeldung geklappt hat."
      : "You can close this window. Check consens to see if you’re signed in.");
    if (lives(parent)) marker("done", "");
    else {
      for (const name of ["started", "stop"]) fs.rmSync(file(name), { force: true });
      fs.rmdirSync(dir);
    }
    return result;
  } catch { return 1; }
}

// The distributable is a single module. From source the entry is cli.mjs.
const entry = fileURLToPath(import.meta.url.endsWith("/claude_window.mjs") ? new URL("./cli.mjs", import.meta.url) : import.meta.url);

// Put a protected ACL on the directory at creation. Its only rule must
// cover the directory, files and subdirectories of this Windows user.
const privateFolder = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner($me)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
} catch { exit 10 }
try {
  $path = $env:CONSENS_JOB
  if ([IO.Directory]::Exists($path)) { exit 11 }
  $folder = [IO.Directory]::CreateDirectory($path, $acl)
  if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 12 }
} catch { exit 13 }
try {
  $actual = $folder.GetAccessControl()
  if (!$actual.AreAccessRulesProtected) { exit 14 }
  $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if ($rules.Count -ne 1) { exit 15 }
  if ($rules[0].IdentityReference.Value -ne $me.Value) { exit 16 }
  if ($rules[0].AccessControlType -ne 'Allow' -or $rules[0].InheritanceFlags -ne 'ContainerInherit, ObjectInherit') { exit 17 }
} catch { exit 18 }
exit 0`;

async function launchFolder(dir) {
  if (process.platform !== "win32") return fs.mkdtempSync(path.join(dir, "consens-claude-"));
  const folder = path.join(dir, "consens-claude-" + randomUUID());
  const { code } = await run(POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", privateFolder],
    { env: { ...process.env, CONSENS_JOB: folder }, timeout: 10000 });
  if (code !== 0) {
    if (code >= 14 && code <= 18) {
      try { fs.rmdirSync(folder); } catch { /* not empty or gone */ }
    }
    throw new Error("private directory unavailable (" + code + ")");
  }
  return folder;
}


const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

function launch(dir, platform, env, start) {
  const options = { cwd: os.tmpdir(), env: childEnv(env), stdio: "ignore", windowsHide: true };
  if (platform === "win32") {
    // START without /B gives the wrapper a separate console. Disable AutoRun and
    // delayed expansion. The quoted variables are local Windows file names.
    if (/["\r\n]/.test(process.execPath + entry + dir)) throw new Error("invalid path");
    options.env.CONSENS_NODE = process.execPath;
    options.env.CONSENS_ENTRY = entry;
    options.env.CONSENS_JOB = dir;
    options.windowsVerbatimArguments = true;
    return start(system("cmd"), ["/d", "/v:off", "/s", "/c", 'start "" "%CONSENS_NODE%" "%CONSENS_ENTRY%" --claude-terminal "%CONSENS_JOB%"'], options);
  }
  // Terminal runs the user's shell first. A different CLAUDE_CONFIG_DIR, key or
  // NODE_OPTIONS from that shell must not change who signs in or what runs.
  const file = path.join(dir, "Claude.command");
  const home = quote(env.HOME || os.homedir());
  const line = `exec /usr/bin/env -i HOME=${home} USER="$USER" LOGNAME="$LOGNAME" PATH="$PATH" LANG="$LANG" TERM="$TERM" TMPDIR="$TMPDIR" ${quote(process.execPath)} ${quote(entry)} --claude-terminal ${quote(dir)}`;
  fs.writeFileSync(file, '#!/bin/sh\n/bin/rm "$0" || exit 1\n' + line + "\n", { flag: "wx", mode: 0o700 });
  return start("/usr/bin/open", ["-a", "/System/Applications/Utilities/Terminal.app", file], options);
}

export async function openClaudeWindow(command, { signal, beforeLaunch, platform = process.platform, env = process.env, start = spawn, dir = os.tmpdir(), timeout = 10000 } = {}) {
  const folder = await launchFolder(dir);
  const file = name => path.join(folder, name);
  const clean = () => {
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still closing */ }
  };
  let opened = false;
  try {
    const german = language(env) === "de";
    if (signal?.aborted || (beforeLaunch && !await beforeLaunch())) return null;
    fs.writeFileSync(file("login.json"), JSON.stringify({ command, parent: process.pid, german }), { flag: "wx", mode: 0o600 });
    const launcher = launch(folder, platform, env, start);
    let failed = false;
    launcher.once("error", () => { failed = true; });
    launcher.once("exit", code => { failed = code !== 0; });
    for (const end = Date.now() + timeout; !failed && !signal?.aborted && Date.now() < end;) {
      if (fs.existsSync(file("started"))) {
        const pid = Number(fs.readFileSync(file("started"), "utf8"));
        if (pid > 0) {
          opened = true;
          return { finished: (async () => {
            let stopping = false;
            while (!fs.existsSync(file("done")) && lives(pid)) {
              if (signal?.aborted && !stopping) {
                stopping = true;
                fs.writeFileSync(file("stop"), "", { flag: "wx", mode: 0o600 });
              }
              await sleep(150);
            }
          })().finally(clean) };
        }
      }
      await sleep(50);
    }
    if (launcher.exitCode === null) launcher.kill();
    return null;
  } finally {
    if (!opened) clean();
  }
}

export class ClaudeSignIn {
  /** `attempt`: what became of the last click, {at, window}, the same for every page that waits for it. `window` is "opening", "open", "closed" or why there is none. */
  constructor({ dir, seat = () => canShowClaude() && activeConsole(), available = canShowClaude(), unsigned = claudeSignedOut, open = openClaudeWindow } = {}) {
    Object.assign(this, { dir, seat, available, unsigned, open, attempt: null });
  }

  async serve(providers) {
    if (this.ending) return this.attempt?.window || "opening";
    const { claude } = providers.drivers;
    const { state, detail } = providers.states.claude;
    const command = claude.program?.command;
    if (!this.available || !command || !providers.allowed.includes("claude") || state !== "signed_out"
        || !["signed_out", "login_expired", ""].includes(detail)) return "unavailable";
    const ending = this.ending = new AbortController();
    const active = () => !ending.signal.aborted && providers.allowed.includes("claude");
    // Later than any before, also where the clock was set back: a page tells by it whether this is news.
    const at = this.at = Math.max(Date.now(), (this.at || 0) + 1);
    const say = (window) => {
      this.attempt = { at, window };
      // The provider's state carries it (providers/index.mjs set).
      providers.set("claude", {});
      return window;
    };
    let window, release;
    const begin = async () => {
      // The terminal or another tab can have finished since the dialog was drawn.
      const current = await claude.find({ hint: command });
      if (!active() || current?.command !== command || current.outdated || !await this.unsigned(command)
          || !active() || claude.program?.command !== command || providers.states.claude.state !== "signed_out") return "unavailable";
      release = await registerPrompt(this.dir, process.pid, ending.signal);
      if (!release) return "computer_busy";
      // Preparing the private Windows folder can itself take some time.
      let awake = true;
      const beforeLaunch = async () => {
        awake = await this.seat();
        const status = providers.states.claude;
        return awake && active() && claude.program?.command === command && status.state === "signed_out"
          && ["signed_out", "login_expired", ""].includes(status.detail);
      };
      window = await this.open(command, { signal: ending.signal, beforeLaunch });
      return window ? "open" : awake ? "unavailable" : "locked";
    };
    // Said only after the last look: a sign-in that worked never passes for one that was broken off.
    const finish = async (became) => {
      try {
        release?.();
        // A status request already in flight can predate the final keychain write.
        if (window && providers.looking?.claude) await providers.looking.claude;
        if (!providers.stopped && providers.allowed.includes("claude")) await providers.refresh("claude", { afterSetup: true });
      } catch { /* the next look says it */ } finally {
        say(became);
        this.ending = null;
      }
      return became;
    };
    say("opening");
    const result = await begin().catch(() => "unavailable");
    if (!window) return finish(result);
    const timer = setTimeout(() => ending.abort(), 10 * 60_000);
    timer.unref();
    const closed = () => { clearTimeout(timer); return finish("closed"); };
    window.finished.then(closed, closed);
    return say(result);
  }

  stop() { this.ending?.abort(); }
}
