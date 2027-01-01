/**
 * Which programs belong to one that was started here, and where on this
 * computer they listen. A port says nothing about whose it is: another program
 * can sit on it, also beside ours, so every look names the program as well.
 */
import fs from "node:fs";
import path from "node:path";

import { POWERSHELL, run, system } from "./process.mjs";

const LOOK = 5000;
const SHELL = ["-NoProfile", "-NonInteractive", "-Command"];
const CIM = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} 0 {2}' -f $_.ProcessId, $_.ParentProcessId, [math]::Round($_.WorkingSetSize / 1024) }";

/** Every process as `{pid, parent, group, kb}`. */
export async function processes({ platform = process.platform, execute = run } = {}) {
  const { stdout } = platform === "win32" ? await execute(POWERSHELL, [...SHELL, CIM], { timeout: 4 * LOOK })
    : await execute("/bin/ps", ["-axo", "pid=,ppid=,pgid=,rss="], { timeout: LOOK });
  return stdout.split("\n").map((line) => line.trim().split(/\s+/).map(Number)).filter((row) => row.length === 4 && row.every(Number.isFinite))
    .map(([pid, parent, group, kb]) => ({ pid, parent, group, kb }));
}

/** `root` and all that came out of it, also what lost its parent and still belongs to its group. */
export function treeOf(rows, root) {
  if (!rows.some(({ pid }) => pid === root)) return [];
  const found = new Set([root, ...rows.filter(({ group }) => group === root).map(({ pid }) => pid)]);
  for (let before = 0; before !== found.size;) {
    before = found.size;
    for (const { pid, parent } of rows) if (found.has(parent)) found.add(pid);
  }
  return rows.filter(({ pid }) => found.has(pid));
}

const uuid = value => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : "";
const linuxBoot = () => uuid(fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim());

/** A change of wall clock cannot distinguish a reboot from a sleeping owner. */
export async function bootSession({ platform = process.platform, execute = run } = {}) {
  try {
    if (platform === "linux") return linuxBoot();
    if (platform === "win32") {
      const key = String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters`;
      const { code, stdout } = await execute(system("reg"), ["query", key, "/v", "BootId"], { timeout: LOOK });
      const value = /^\s*BootId\s+REG_DWORD\s+(0x[\da-f]+)\s*$/im.exec(stdout)?.[1];
      return code === 0 && value ? value.toLowerCase() : "";
    }
    const { code, stdout } = await execute("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { timeout: LOOK });
    return code === 0 ? uuid(stdout.trim()) : "";
  } catch { return ""; }
}

/** When a process began, as the system says it, "" for none: a number alone is given out again. */
export async function birthOf(pid, { platform = process.platform, execute = run, stable = false } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return "";
  // ps on Linux reconstructs the date from today's clock. Field 22 is
  // measured from boot and stays the same when the clock is set.
  if (stable && platform === "linux") {
    try {
      const row = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const ticks = row.slice(row.lastIndexOf(")") + 2).split(" ")[19];
      const boot = linuxBoot();
      return boot && /^\d+$/.test(ticks) ? boot + ":" + ticks : "";
    } catch { return ""; }
  }
  const time = stable ? "StartTime.ToUniversalTime().Ticks" : "StartTime.Ticks";
  const { code, stdout } = platform === "win32" ? await execute(POWERSHELL, [...SHELL, `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).${time}`], { timeout: 2 * LOOK })
    : await execute("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { LC_ALL: "C", ...(stable && { TZ: "UTC" }) }, timeout: LOOK });
  return stable && code !== 0 ? "" : stdout.trim();
}

const WIDE = new Set(["*", "0.0.0.0", "::"]);
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1)$/;
/** `v6` also where such a socket takes both kinds. */
const place = (pid, text, v6) => {
  const [, host, port] = /^\[?([^\]]*?)\]?:(\d+)$/.exec(text) || [];
  return port ? { pid, host: WIDE.has(host) ? "*" : host, port: Number(port), v6: v6 ?? host.includes(":") } : null;
};

const connection = (pid, local, remote) => {
  const endpoint = (text) => place(pid, text.replace(/^\[::ffff:(?=127\.)/i, "["));
  const here = endpoint(local), there = endpoint(remote);
  return here && there ? { ...here, remote: there.host, peer: there.port } : null;
};

/** `lsof -Fptn`: a line per field, the program first. */
export function readLsof(text) {
  const found = [];
  let pid = 0;
  let v6 = false;
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "t") v6 = line === "tIPv6";
    else if (line[0] === "n") {
      const [local, remote] = line.slice(1).split("->");
      found.push(remote ? connection(pid, local, remote) : place(pid, local, v6));
    }
  }
  return found.filter(Boolean);
}

/** `netstat -ano`: the word for listening is in the language of the system, the missing other end is not. */
export const readNetstat = (text) => text.split("\n").map((line) => /^\s*TCP\s+(\S+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line)).filter(Boolean)
  .map(([, address, pid]) => place(Number(pid), address)).filter(Boolean);

const words = (hex) => hex.match(/.{8}/g).map((word) => word.match(/../g).reverse().join(""));
const v4 = (hex) => words(hex)[0].match(/../g).map((byte) => parseInt(byte, 16)).join(".");
function v6(hex) {
  const all = words(hex).join("");
  if (/^0{32}$/.test(all)) return "::";
  if (/^0{31}1$/.test(all)) return "::1";
  if (/^0{20}f{4}/i.test(all)) return v4(hex.slice(24));
  return all.match(/.{4}/g).map((part) => parseInt(part, 16).toString(16)).join(":");
}

/** Linux: the sockets of the system, and which program has each one open. */
export function readProc(pids, root = "/proc", connected = false) {
  const open = new Map();
  for (const name of ["tcp", "tcp6"]) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(root, "net", name), "utf8");
    } catch { /* without IPv6 there is no such file */ }
    const endpoint = (text) => {
      const [address, port] = text.split(":");
      return `${name === "tcp" ? v4(address) : `[${v6(address)}]`}:${parseInt(port, 16)}`;
    };
    for (const line of text.split("\n").slice(1)) {
      const [, local, remote, state, , , , , , inode] = line.trim().split(/\s+/);
      if (state !== (connected ? "01" : "0A")) continue;
      open.set(inode, { text: endpoint(local), remote: connected && endpoint(remote), six: name === "tcp6" });
    }
  }
  return pids.flatMap((pid) => {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, String(pid), "fd"));
    } catch { /* gone, or somebody else's */ }
    return names.map((name) => {
      try {
        const socket = open.get(/^socket:\[(\d+)\]$/.exec(fs.readlinkSync(path.join(root, String(pid), "fd", name)))?.[1]);
        return socket?.remote ? connection(pid, socket.text, socket.remote) : socket && place(pid, socket.text, socket.six);
      } catch {
        return null;
      }
    }).filter(Boolean);
  });
}

/** Everything that listens on this computer as far as this user may see, as `{pid, host, port, v6}`, where "*" is every address. */
export async function listeners({ platform = process.platform, execute = run, root = "/proc", rows = [] } = {}) {
  if (platform === "win32") return readNetstat((await execute(system("netstat"), ["-ano"], { timeout: LOOK })).stdout);
  if (platform === "linux") return readProc(rows.map(({ pid }) => pid), root);
  return readLsof((await execute("/usr/sbin/lsof", ["-nPw", "-iTCP", "-sTCP:LISTEN", "-Fptn"], { timeout: LOOK })).stdout);
}

/** A listener can change between looking and dialing. Match the accepted end of this very socket. */
export async function accepted(pids, port, { platform = process.platform, execute = run, root } = {}) {
  if (!pids.length) return [];
  if (platform === "linux") return readProc(pids, root, true);
  if (platform === "win32") {
    const { stdout } = await execute(system("netstat"), ["-ano"], { timeout: LOOK });
    return stdout.split("\n").map((line) => /^\s*TCP\s+(\S+)\s+(\S+)\s+\S+\s+(\d+)\s*$/.exec(line))
      .filter((row) => row && pids.includes(Number(row[3]))).map(([, local, remote, pid]) => connection(Number(pid), local, remote)).filter(Boolean);
  }
  const { stdout } = await execute("/usr/sbin/lsof", ["-nPwa", "-p", pids.join(","), `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fptn"], { timeout: LOOK });
  return readLsof(stdout).filter((one) => pids.includes(one.pid));
}

/** Whether a program can be reached from another computer. */
export const outward = ({ host }) => !LOOPBACK.test(host);

/**
 * Where on this computer `port` of these programs is reached, "" for nowhere.
 * One that listens on every address is passed over by the system where another
 * program names that very address, so such an address is not taken.
 */
export function reach(all, pids, port) {
  const mine = all.filter((one) => one.port === port && pids.has(one.pid));
  const taken = (host) => all.some((one) => one.port === port && one.host === host && !pids.has(one.pid));
  const exact = mine.find(({ host }) => LOOPBACK.test(host));
  if (exact) return exact.host;
  const wide = mine.filter(({ host }) => host === "*");
  if (!wide.length) return "";
  return ["127.0.0.1", ...(wide.some((one) => one.v6) ? ["::1"] : [])].find((host) => !taken(host)) || "";
}
