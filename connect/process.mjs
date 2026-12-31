import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const LINE_LIMIT = 32 * 1024 * 1024;
/** How long a process may take to be gone once it was told to be. */
const LEAVING = 1000;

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

/** Children of a command keep running when only the provider program is ended, so the whole tree goes. Returns whom it told. */
export function killTree(pid, signal = "SIGTERM") {
  if (!pid) return [];
  if (process.platform === "win32") {
    spawnSync(system("taskkill"), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return [];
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
  return victims;
}

/** The same, and whoever does not listen has to go. Each is remembered: once its parent is gone nothing leads to a child any more. */
export function endTree(pid, wait = 3000) {
  const told = killTree(pid);
  if (told.length) setTimeout(() => { for (const one of told) try { process.kill(one, "SIGKILL"); } catch { /* it listened */ } }, wait).unref();
}

/** Who is still there of a group whose first process has ended. */
export function groupOf(first) {
  if (!first || process.platform === "win32") return [];
  const table = spawnSync("ps", ["-axo", "pid=,pgid="], { encoding: "utf8" }).stdout || "";
  const members = table.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number)).filter(([, group]) => group === first).map(([pid]) => pid);
  // With somebody of that number in it, it is a new group of somebody else's.
  return members.includes(first) ? [] : members;
}

/** What `ps` calls the age of a process, in seconds. */
export const seconds = (elapsed) => {
  const [days, clock] = elapsed.includes("-") ? elapsed.split("-") : [0, elapsed];
  return clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86_400;
};

/**
 * What a command left behind after cutting itself loose from its parents. The
 * session's temporary folder has a random name that only its own processes can
 * know. macOS hides the environment of its own programs (sh, perl), so those
 * are recognised by what they have open, or as orphans that began during the
 * session, in the chat's folder: a person's own shell there is none of that.
 */
export async function strays({ tmp, workspace = "", since = 0 }, execute = run) {
  const mark = tmp.replace(/^\/private(?=\/tmp\/)/, "");
  const found = new Set();
  if (process.platform === "linux") {
    for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        if (fs.readFileSync(`/proc/${pid}/environ`, "latin1").includes(mark)) found.add(Number(pid));
      } catch { /* somebody else's, or gone */ }
    }
  }
  if (process.platform === "darwin") {
    const orphans = new Set();
    const { stdout: table } = await execute("/bin/ps", ["-xwwEo", "pid=,ppid=,etime=,command="]);
    for (const line of table.split("\n")) {
      const [, pid, parent, elapsed, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) || [];
      if (!pid) continue;
      if (command.includes(mark)) found.add(Number(pid));
      else if (parent === "1" && !/ [A-Za-z_]\w*=/.test(command) && Date.now() - seconds(elapsed) * 1000 >= since - 1000) orphans.add(Number(pid));
    }
    const { stdout: open } = await execute("/usr/sbin/lsof", ["-nPwa", "-u", String(process.getuid()), "-d", "cwd,0-20", "-Ffn"]);
    let pid = 0;
    let slot = "";
    for (const line of open.split("\n")) {
      if (line[0] === "p") pid = Number(line.slice(1));
      else if (line[0] === "f") slot = line.slice(1);
      else if (line.includes(mark)) found.add(pid);
      else if (workspace && slot === "cwd" && orphans.has(pid) && (`${line.slice(1)}/`).startsWith(`${workspace}/`)) found.add(pid);
    }
  }
  found.delete(process.pid);
  return [...found];
}

export async function endStrays(session, execute) {
  const found = await strays(session, execute).catch(() => []);
  for (const pid of found) {
    try {
      process.kill(pid, "SIGKILL");
    } catch { /* already gone */ }
  }
  await ended(found);
}

export function lives(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves when none of them is there any more. A signal is only sent, and one whose parent never asks for it stays in the list for good: hence the limit. */
export async function ended(pids, limit = LEAVING) {
  for (const end = Date.now() + limit; Date.now() < end && pids.some(lives);) await new Promise((resolve) => { setTimeout(resolve, 10); });
}

/**
 * A provider program that speaks one JSON object per line in both directions.
 * `gone` resolves when it has ended and, where commands ran in `tmp`, nothing
 * of them is left either. Without `orphans` it looks only for `tmp`: in a folder
 * of the user's own, a program without a parent may be theirs.
 */
export class JsonLines {
  /** `onLog` takes the lines of the program's log that are for it (returns true); the others are what it says before it fails. */
  constructor(command, args, { cwd, env, tmp = "", orphans = true, onMessage, onLog = null, onExit }) {
    this.alive = true;
    const since = Date.now();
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
          try {
            if (message && typeof message === "object") onMessage(message);
          } catch {
            // Something we cannot read any more ends this answer, not the whole program.
            this.kill();
          }
        }
        end = rest.indexOf("\n");
      }
      if (rest.length > LINE_LIMIT) this.kill();
    });
    const keep = (text) => { this.stderr = (this.stderr + text).slice(-8000); };
    const words = new StringDecoder("utf8");
    let unread = "";
    this.child.stderr.on("data", (chunk) => {
      if (!onLog) {
        keep(chunk);
        return;
      }
      const lines = (unread + words.write(chunk)).split("\n");
      unread = lines.pop();
      for (const line of lines) {
        let taken = false;
        try {
          taken = onLog(line);
        } catch { /* a line nobody can read is kept like any other */ }
        if (!taken) keep(`${line}\n`);
      }
      if (unread.length > LINE_LIMIT) unread = "";
    });
    this.child.stdin.on("error", () => {});
    let left;
    this.gone = new Promise((resolve) => { left = resolve; });
    let ended = false;
    const finish = (code) => {
      if (ended) return;
      ended = true;
      this.alive = false;
      if (unread) keep(unread);
      onExit(code, this.stderr);
      if (tmp) endStrays({ tmp, workspace: orphans ? cwd : "", since }).then(left);
      else left();
    };
    this.child.on("error", () => finish(-1));
    this.child.on("close", finish);
    // Something it started may still hold its output open, and then "close" never comes.
    this.child.on("exit", (code) => { setTimeout(() => finish(code), 1000).unref(); });
  }

  send(message) {
    if (!this.alive || !this.child.stdin.writable) return false;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  kill(signal) {
    if (!this.alive) return;
    const { pid } = this.child;
    killTree(pid, signal);
    setTimeout(() => {
      if (this.alive) killTree(pid, "SIGKILL");
    }, 3000).unref();
  }
}

export function run(command, args, { env, cwd, timeout = 15000, input } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch {
      // A damaged program (half a download) throws here instead of reporting an error.
      resolve({ code: -1, stdout: "", stderr: "" });
      return;
    }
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
