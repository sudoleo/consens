/** What the two scripts beside this one share: looking at processes and windows, and keeping the score. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WINDOWS = process.platform === "win32";
const MB = 1024 * 1024;

export const run = (program, args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
let swift;
export function hand(...args) {
  if (WINDOWS) return run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, "hand.ps1"), ...args.map(String)]);
  if (!swift) {
    swift = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hand-")), "hand");
    run("/usr/bin/xcrun", ["swiftc", "-O", path.join(HERE, "hand.swift"), "-o", swift]);
  }
  return run(swift, args.map(String));
}

/** [{pid, parent, name}] of the app: its own process and everything below it. */
export function family(root) {
  const lines = WINDOWS
    ? run("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }"])
    : run("/bin/ps", ["-axwwo", "pid=,ppid=,command="]);
  // PowerShell ends its lines with \r\n, and "." does not match the \r.
  const all = lines.split(/\r?\n/).map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, pid, parent, name]) => ({ pid: Number(pid), parent: Number(parent), name }));
  const found = all.filter(({ pid }) => pid === root);
  for (const member of found) found.push(...all.filter(({ parent, pid }) => parent === member.pid && !found.some((known) => known.pid === pid)));
  return found;
}

function usage(pid) {
  if (WINDOWS) {
    const [memory, seconds] = hand("usage", pid).split(" ").map(Number);
    return { memory: memory / MB, seconds };
  }
  const [, amount, unit] = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(run("/usr/bin/footprint", [String(pid)]));
  const [minutes, seconds] = run("/bin/ps", ["-o", "time=", "-p", String(pid)]).split(":").map(Number);
  return { memory: Number(amount) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit], seconds: minutes * 60 + seconds };
}

export const total = (members) => members.map(({ pid }) => usage(pid)).reduce((sum, one) => ({ memory: sum.memory + one.memory, seconds: sum.seconds + one.seconds }), { memory: 0, seconds: 0 });

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const checks = [];
export function check(name, good, detail = "") {
  checks.push(good);
  console.log(`${good ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

export function finish() {
  process.exit(checks.length && checks.every(Boolean) ? 0 : 1);
}
