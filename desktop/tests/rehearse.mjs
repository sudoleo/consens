/**
 * Plays the built app through against a server that is not consens.
 *
 *   node desktop/tests/rehearse.mjs budget <program>            idle, already connected: memory, processor, disk. Shows only the symbol.
 *   node desktop/tests/rehearse.mjs pair <program> <pictures>   connects as a person would: browser, question, click.
 *                                                               Takes over screen and mouse, so only where nobody sits.
 *   node desktop/tests/rehearse.mjs package <id> <pictures>     the same with an installed Windows package
 *
 * Exit code 1 when something is not as docs/connect.md promises.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { tell } from "../../connect/control.mjs";
import { locate, readJson } from "../../connect/paths.mjs";
import { FakeServer, newChat, question, sleep, until } from "../../tests/connect/helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WINDOWS = process.platform === "win32";
const LIMIT = { memory: WINDOWS ? 60 : 50, cpuPerHour: 1 };
const SETTLE = 60;
const WATCH = 180;
const MB = 1024 * 1024;
const TOKEN = `cns_dev_${"a".repeat(43)}`;
const ACCOUNT = "max@beispiel.de";
const DEVICE = { id: "d1", token: TOKEN, account: ACCOUNT, key: "c0".repeat(12), name: "Test" };
/** What /app?connect=desktop does once somebody is signed in there. */
const PAGE = `<!doctype html><title>consens</title><p>consens</p><script>
const asked = new URLSearchParams(location.search);
if (asked.get("port")) location.replace("http://127.0.0.1:" + Number(asked.get("port")) + "/pair?code=K7QXM-3PRTA&state=" + asked.get("state"));
</script>`;

const run = (program, args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
let swift;
function hand(...args) {
  if (WINDOWS) return run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, "hand.ps1"), ...args.map(String)]);
  if (!swift) {
    swift = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hand-")), "hand");
    run("/usr/bin/xcrun", ["swiftc", "-O", path.join(HERE, "hand.swift"), "-o", swift]);
  }
  return run(swift, args.map(String));
}

/** [{pid, parent, name}] of the app: its own process and everything below it. */
function family(root) {
  const lines = WINDOWS
    ? run("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }"])
    : run("/bin/ps", ["-axwwo", "pid=,ppid=,command="]);
  const all = lines.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, pid, parent, name]) => ({ pid: Number(pid), parent: Number(parent), name }));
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

const total = (members) => members.map(({ pid }) => usage(pid)).reduce((sum, one) => ({ memory: sum.memory + one.memory, seconds: sum.seconds + one.seconds }), { memory: 0, seconds: 0 });
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));

async function stage({ port = 0 } = {}) {
  const server = new FakeServer({ pages: {
    "/app": () => [200, PAGE],
    "/connect/pair/inspect": () => [200, { account: ACCOUNT }],
    "/connect/pair": () => [201, { device_id: DEVICE.id, token: TOKEN, account_key: DEVICE.key }],
  } });
  await until(() => server.http.address());
  if (port) {
    await new Promise((resolve) => { server.http.close(resolve); });
    await new Promise((resolve) => { server.http.listen(port, "127.0.0.1", resolve); });
  }
  // As routers/connect.py does it, so that an idle line costs what it costs there.
  setInterval(() => { for (const socket of server.wss.clients) socket.send(JSON.stringify({ t: "ping", n: 1 })); }, 20_000).unref();
  // Names of people and folders are not all English.
  const home = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "consens-"))), "Jörg Müller");
  fs.mkdirSync(home, { recursive: true });
  const more = { CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens"), CONSENS_BASE: server.base };
  return { server, home, more, paths: locate(more), env: { ...process.env, ...more, HOME: home, ...(WINDOWS ? {} : { PATH: "/usr/bin:/bin" }) } };
}

const checks = [];
function check(name, good, detail = "") {
  checks.push(good);
  console.log(`${good ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

async function budget(program) {
  const { server, home, paths, env } = await stage();
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(paths.device, JSON.stringify({ ...DEVICE, base: server.base }));
  const app = spawn(program, [], { env, stdio: "ignore" });
  try {
    await until(() => server.hellos.length, 30_000);
    await sleep(SETTLE * 1000);
    const members = family(app.pid).filter(({ name }) => !/conhost/i.test(name));
    const before = total(members);
    const since = Date.now();
    await sleep(WATCH * 1000);
    const after = total(members);
    const perHour = ((after.seconds - before.seconds) / WATCH) * 3600;
    const written = files(home).filter((file) => fs.statSync(file).mtimeMs > since);
    check("two processes", members.length === 2, members.map(({ name }) => name.split(/[\\/]/).at(-1)).join(", "));
    check("memory", after.memory <= LIMIT.memory, `${after.memory.toFixed(1)} of ${LIMIT.memory} MB`);
    // The clock of the system ticks in steps of 10 to 16 ms: two of them say nothing.
    check("processor", after.seconds - before.seconds <= 0.035 || perHour <= LIMIT.cpuPerHour, `${perHour.toFixed(2)} of ${LIMIT.cpuPerHour} s an hour, from ${WATCH} s`);
    check("nothing written", !written.length, written.join(", "));
    app.kill();
    await sleep(3000);
    const left = members.filter(({ pid }) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    check("nothing left after the end", !left.length, left.map(({ name }) => name).join(", "));
  } finally {
    app.kill();
    server.close();
  }
}

/** The window belongs to a process of its own. */
async function look(root, wanted = "--window", limit = 30_000) {
  return until(() => {
    for (const { pid, name } of family(root())) {
      if (!name.includes(wanted)) continue;
      const line = hand("windows", pid).split("\n").find(Boolean);
      if (line) {
        const [id, x, y, width, height] = line.trim().split(" ").map(Number);
        return { pid, id, x, y, width, height };
      }
    }
    return null;
  }, limit);
}

async function pair({ server, paths, root, pictures, again }) {
  fs.mkdirSync(pictures, { recursive: true });
  const window = await look(root);
  check("the browser brought the question", server.asked.includes("/app"));
  await sleep(1000);
  hand("picture", window.id, path.join(pictures, "connect.png"));
  check("nothing is connected before the click", !server.asked.includes("/connect/pair") && !fs.existsSync(paths.device));
  // The middle of the button, from the lower edge: ui/page.css. A window's points are pixels on these machines.
  hand("click", window.x + window.width / 2, window.y + window.height - 85);
  await until(() => readJson(paths.device)?.token, 20_000).catch(() => {});
  check("connected after the click", readJson(paths.device)?.account === ACCOUNT);
  await until(() => server.hellos.length, 20_000).catch(() => {});
  check("the line is up", server.hellos.length === 1);
  await until(() => !family(root()).some(({ name }) => name.includes("--window")), 10_000).catch(() => {});
  check("the window has gone", !family(root()).some(({ name }) => name.includes("--window")));
  const status = await tell(paths, "status", { timeout: 5000 });
  check("the program answers", status?.host === "desktop", JSON.stringify(status?.providers?.claude?.state));
  if (!WINDOWS) {
    const chat = await newChat(server, { title: "Reiseplan Lissabon" });
    server.request("POST", "/agent", question(chat, "hang", { model_id: "plan:claude:opus" }));
    await sleep(1500);
  }
  // A second start shows the menu of the first.
  again();
  const menu = await until(() => {
    const line = hand("windows", root()).split("\n").find(Boolean);
    return line && line.trim().split(" ").map(Number);
  }, 15_000).catch(() => null);
  check("a second start opens the menu", Boolean(menu));
  if (menu) {
    await sleep(700);
    hand("picture", menu[0], path.join(pictures, "menu.png"));
  }
}

/** Claude Code as recorded, in the place its installer uses (tests/connect/fake_claude.mjs). */
function fakeClaude(home) {
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(HERE, "..", "..", "tests", "connect", "fake_claude.mjs"), path.join(bin, "claude.mjs"));
  fs.writeFileSync(path.join(bin, "fake.json"), "{}");
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, "claude.mjs")}" "$@"\n`, { mode: 0o755 });
}

async function pairProgram(program, pictures) {
  const { server, home, paths, env } = await stage();
  if (!WINDOWS) fakeClaude(home);
  const app = spawn(program, [], { env, stdio: "ignore" });
  try {
    await pair({ server, paths, root: () => app.pid, pictures, again: () => spawn(program, [], { env, stdio: "ignore" }) });
  } finally {
    app.kill();
    server.close();
  }
}

/** Windows starts packages itself, so what the app needs to know lies in the user's environment, as the workflow has put it there. */
async function pairPackage(id, pictures) {
  const { server } = await stage({ port: Number(new URL(process.env.CONSENS_BASE).port) });
  const start = () => run("powershell.exe", ["-NoProfile", "-Command", `Start-Process 'shell:AppsFolder\\${id}'`]);
  const root = () => Number(run("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \"Name = 'consens.exe'\" | Where-Object { $_.CommandLine -notmatch '--window' } | Sort-Object CreationDate | Select-Object -First 1).ProcessId"]) || 0);
  start();
  try {
    await until(() => root(), 30_000);
    await pair({ server, paths: locate(), root, pictures, again: start });
  } finally {
    run("powershell.exe", ["-NoProfile", "-Command", "Stop-Process -Name consens -Force -ErrorAction SilentlyContinue; exit 0"]);
    server.close();
  }
}

const [what, target, pictures] = process.argv.slice(2);
if (what === "budget" && target) await budget(path.resolve(target));
else if (what === "pair" && pictures) await pairProgram(path.resolve(target), path.resolve(pictures));
else if (what === "package" && pictures) await pairPackage(target, path.resolve(pictures));
else {
  console.error("budget <program> | pair <program> <pictures> | package <id> <pictures>");
  process.exit(2);
}
process.exit(checks.length && checks.every(Boolean) ? 0 : 1);
