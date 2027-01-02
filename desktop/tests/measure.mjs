/** What the two scripts beside this one share: looking at processes and windows, and keeping the score. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { processes, treeOf } from "../../connect/listening.mjs";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WINDOWS = process.platform === "win32";
const MB = 1024 * 1024;

export const run = (program, args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
/** macOS may still read a disk right after its last program ended, and then refuses even -force. */
export function eject(volume) {
  for (let left = 30; ; left--) {
    try {
      return run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", volume]);
    } catch (error) {
      if (!left) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

/** A disk image of this folder. macOS may still look through what was just signed, and then refuses. */
export function pack(volume, folder, image) {
  for (let left = 5; ; left--) {
    try {
      return run("/usr/bin/hdiutil", ["create", "-quiet", "-ov", "-volname", volume, "-srcfolder", folder, "-format", "UDRO", image]);
    } catch (error) {
      if (!left) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
}

let swift;
export function prepareHand() {
  if (WINDOWS || swift) return;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hand-")), "hand");
  run("/usr/bin/xcrun", ["swiftc", "-O", path.join(HERE, "hand.swift"), "-o", file]);
  swift = file;
}

export const handFile = () => { prepareHand(); return swift; };

export function hand(...args) {
  if (WINDOWS) return run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, "hand.ps1"), ...args.map(String)]);
  prepareHand();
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

export function sameFamily(before, after) {
  return before.length === after.length && before.every(({ pid, parent }) => after.some((one) => one.pid === pid && one.parent === parent));
}

// The first look can coincide with strain.mjs asking sysctl after a minute.
// Wait for the whole tree to settle, even if it has more processes than allowed.
export async function steadyFamily(root, read = family, pause = sleep) {
  const snapshot = () => read(root).filter(({ name }) => !WINDOWS || !/^conhost\.exe(?:\s|$)/i.test(name));
  let members = snapshot();
  for (let attempt = 0; attempt < 5; attempt++) {
    await pause(1000);
    const next = snapshot();
    if (next.length && sameFamily(members, next)) return next;
    members = next;
  }
  throw new Error(`Process tree of ${root} did not settle: ${members.map(({ pid }) => pid).join(", ")}`);
}

// The Linux job runs the provider programs without a desktop app. One ps
// snapshot keeps short-lived children and their resident sizes together.
export async function programMemory(root, { platform = process.platform, execute } = {}) {
  if (platform !== "linux") return total(family(root)).memory;
  const members = treeOf(await processes({ platform, execute }), root);
  if (!members.length) throw new Error(`Missing provider process ${root} in ps`);
  return members.reduce((kb, member) => kb + member.kb, 0) / 1024;
}

/** Linux tells both in files, the memory as what is resident. One that has just ended takes nothing any more. */
export function usageOf(pid, root = "/proc") {
  const read = (name) => fs.readFileSync(path.join(root, String(pid), name), "utf8");
  try {
    const memory = Number(/^VmRSS:\s+(\d+) kB/m.exec(read("status"))?.[1] || 0) / 1024;
    // The name in brackets may hold spaces and brackets. The kernel gives times to programs in hundredths of a second.
    const fields = read("stat").replace(/^.*\) /s, "").split(" ");
    return { memory, seconds: (Number(fields[11]) + Number(fields[12])) / 100 };
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes(error.code)) return { memory: 0, seconds: 0 };
    throw error;
  }
}

export function usage(pid) {
  if (process.platform === "linux") return usageOf(pid);
  const [memory, seconds] = hand("usage", pid).split(" ").map(Number);
  return { memory: memory / MB, seconds };
}

export const total = (members) => members.map(({ pid }) => usage(pid)).reduce((sum, one) => ({ memory: sum.memory + one.memory, seconds: sum.seconds + one.seconds }), { memory: 0, seconds: 0 });

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * What the idle app may take, in seconds an hour. The shared Macs of the CI are
 * several times slower for minutes, and then a Node that does nothing takes
 * several times as long as well: 0.08 to 0.11 s an hour on a quiet one, up to
 * 0.5 s on a slowed one. `bare` is that Node, measured beside the app. The limit
 * grows with it and never falls below `quiet`.
 */
export function processorLimit(quiet, bare, { shared }) {
  return shared ? quiet * Math.min(4, Math.max(1, bare / 0.12)) : quiet;
}

const checks = [];
export function check(name, good, detail = "") {
  checks.push(good);
  console.log(`${good ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

export function finish() {
  process.exit(checks.length && checks.every(Boolean) ? 0 : 1);
}
