/** Keeps the computer from falling asleep on its own while an answer is running, and only then. */
import { spawn } from "node:child_process";

import { POWERSHELL, stepBack } from "./process.mjs";

/**
 * ES_CONTINUOUS and ES_SYSTEM_REQUIRED in decimal, because PowerShell reads
 * 0x80000001 as a negative number. The helper compiles a line of C#, which a
 * weak computer feels, and no computer falls asleep within seconds: so there it
 * is only started for answers that take longer.
 */
const LATER = { win32: 20_000 };

const WINDOWS = "$k = Add-Type -PassThru -Name K -Namespace C -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; "
  + "if ($k::SetThreadExecutionState(2147483649) -eq 0) { exit 1 }; [void][Console]::In.ReadLine()";

function command(platform, pid) {
  if (platform === "darwin") return ["/usr/bin/caffeinate", ["-i", "-w", String(pid)]];
  if (platform === "linux") return ["systemd-inhibit", ["--what=idle:sleep", "--who=consens", "--why=Answer in progress", "--mode=block", "cat"]];
  if (platform === "win32") return [POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS]];
  return null;
}

export class Awake {
  constructor({ platform = process.platform, start = spawn, later = LATER[platform] || 0, log = () => {} } = {}) {
    Object.assign(this, { platform, start, later, log });
    this.holders = 0;
    this.child = null;
  }

  /** Returns the function that lets go again. */
  hold() {
    this.holders += 1;
    if (this.holders === 1) {
      if (this.later) this.timer = setTimeout(() => this.begin(), this.later);
      else this.begin();
    }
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
    stepBack(this.child);
    const { child } = this;
    child.on("error", () => this.log("awake_failed", {}));
    // It ends with us; before that it means that the computer may fall asleep.
    child.on("exit", (code) => { if (this.child === child) this.log("awake_failed", { code }); });
    this.child.stdin?.on("error", () => {});
  }

  end() {
    clearTimeout(this.timer);
    const { child } = this;
    this.child = null;
    child?.stdin?.end();
    child?.kill();
  }
}
