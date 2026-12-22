/** Keeps the computer from falling asleep on its own while an answer is running, and only then. */
import { spawn } from "node:child_process";

import { POWERSHELL } from "./process.mjs";

const WINDOWS = "$k = Add-Type -PassThru -Name K -Namespace C -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; "
  + "[void]$k::SetThreadExecutionState(0x80000001); [void][Console]::In.ReadLine()";

function command(platform, pid) {
  if (platform === "darwin") return ["/usr/bin/caffeinate", ["-i", "-w", String(pid)]];
  if (platform === "linux") return ["systemd-inhibit", ["--what=idle:sleep", "--who=consens", "--why=Answer in progress", "--mode=block", "cat"]];
  if (platform === "win32") return [POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS]];
  return null;
}

export class Awake {
  constructor({ platform = process.platform, start = spawn } = {}) {
    Object.assign(this, { platform, start });
    this.holders = 0;
    this.child = null;
  }

  /** Returns the function that lets go again. */
  hold() {
    this.holders += 1;
    if (this.holders === 1) this.begin();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.holders -= 1;
      if (!this.holders) this.end();
    };
  }

  begin() {
    const [program, args] = command(this.platform, process.pid) || [];
    if (!program) return;
    // Every helper reads our pipe or watches our process, so none outlives a crash.
    this.child = this.start(program, args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    this.child.on("error", () => {});
    this.child.stdin?.on("error", () => {});
  }

  end() {
    this.child?.stdin?.end();
    this.child?.kill();
    this.child = null;
  }
}
