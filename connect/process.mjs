import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const LINE_LIMIT = 32 * 1024 * 1024;

/**
 * A program of the system by its full path. Windows looks for a bare name in
 * the current folder first, and Git brings a tar of its own that takes "C:"
 * for the name of a computer.
 */
export const system = (name, folder = "") => (process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", folder, `${name}.exe`) : name);

export const POWERSHELL = system("powershell", "WindowsPowerShell\\v1.0");

/** Behind whatever the person is doing. Everything the program starts inherits it. */
export function stepBack(child) {
  try {
    if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch { /* already gone */ }
}

/** Children of a command keep running when only the provider program is ended, so the whole tree goes. */
export function killTree(pid, signal = "SIGTERM") {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync(system("taskkill"), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const victims = [pid];
  const table = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout || "";
  const parents = table.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  for (let i = 0; i < victims.length; i += 1) {
    for (const [child, parent] of parents) if (parent === victims[i] && !victims.includes(child)) victims.push(child);
  }
  try {
    process.kill(-pid, signal);
  } catch { /* not a group leader any more */ }
  for (const victim of victims.reverse()) {
    try {
      process.kill(victim, signal);
    } catch { /* already gone */ }
  }
}

/** A provider program that speaks one JSON object per line in both directions. */
export class JsonLines {
  constructor(command, args, { cwd, env, onMessage, onExit }) {
    this.alive = true;
    this.stderr = "";
    this.child = spawn(command, args, {
      cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
    });
    stepBack(this.child);
    let rest = "";
    const decoder = new StringDecoder("utf8");
    this.child.stdout.on("data", (chunk) => {
      rest += decoder.write(chunk);
      let end = rest.indexOf("\n");
      while (end >= 0) {
        const line = rest.slice(0, end).trim();
        rest = rest.slice(end + 1);
        if (line) {
          let message = null;
          try {
            message = JSON.parse(line);
          } catch { /* a warning printed to stdout is not part of the protocol */ }
          if (message && typeof message === "object") onMessage(message);
        }
        end = rest.indexOf("\n");
      }
      if (rest.length > LINE_LIMIT) this.kill();
    });
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-8000);
    });
    this.child.stdin.on("error", () => {});
    let ended = false;
    const finish = (code) => {
      if (ended) return;
      ended = true;
      this.alive = false;
      onExit(code, this.stderr);
    };
    this.child.on("error", () => finish(-1));
    this.child.on("close", finish);
  }

  send(message) {
    if (!this.alive || !this.child.stdin.writable) return false;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  kill() {
    if (!this.alive) return;
    const { pid } = this.child;
    killTree(pid);
    setTimeout(() => {
      if (this.alive) killTree(pid, "SIGKILL");
    }, 3000).unref();
  }
}

export function run(command, args, { env, cwd, timeout = 15000, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    stepBack(child);
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => killTree(child.pid, "SIGKILL"), timeout);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const finish = (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    child.on("error", () => finish(-1));
    child.on("close", finish);
  });
}
