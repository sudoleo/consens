/**
 * The whole program in a process of its own for storm.mjs, which tells it over
 * IPC what goes wrong: it dies hard after the so-many-th change on the disk, the
 * disk is full, the clock jumps. What reached the provider stands in `asked.jsonl`,
 * written past all of that.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { App } from "../../connect/app.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { Slots } from "../../connect/slots.mjs";
import { FakeDriver } from "./fake_driver.mjs";

const { STORM_BASE: base, CONSENS_HOME: home, STORM_PACE: pace = "4", STORM_SLOTS: slots = "4", STORM_KILL: kill = "", STORM_TOKEN: token = "", STORM_BROWSER: browser = "", STORM_PROJECT: project = "" } = process.env;
const real = { ...fs };
let left = kill ? Number(kill) : Infinity;
let full = false;
let ahead = 0;

const now = Date.now;
Date.now = () => now() + ahead;
const NativeDate = Date;
globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [now() + ahead])); } };

const none = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
/** Every change on the disk is one step. The process dies right after it, as with kill -9. */
const changed = (name, grows) => {
  fs[name] = (...args) => {
    if (full && grows(...args)) none();
    const done = real[name](...args);
    left -= 1;
    if (left <= 0) process.kill(process.pid, "SIGKILL");
    return done;
  };
};
const makes = (_file, flags = "r") => /^[wa]/.test(flags);
for (const name of ["writeFileSync", "appendFileSync", "symlinkSync", "mkdtempSync", "copyFileSync", "renameSync", "linkSync"]) changed(name, () => true);
changed("mkdirSync", (dir) => !real.existsSync(dir));
for (const name of ["rmSync", "unlinkSync", "rmdirSync", "fchmodSync"]) changed(name, () => false);
fs.openSync = (...args) => {
  if (full && makes(...args)) none();
  const handle = real.openSync(...args);
  if (makes(...args)) {
    left -= 1;
    if (left <= 0) process.kill(process.pid, "SIGKILL");
  }
  return handle;
};

/** Straight into the file: nothing of it counts as a step or fails on the full disk. */
const writer = (name) => { const handle = real.openSync(path.join(home, name), "a"); return (line) => real.writeSync(handle, `${line}\n`); };
real.mkdirSync(home, { recursive: true });
const [asked, events, own] = ["asked.jsonl", "events.log", "own.pids"].map(writer);
const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
const person = path.join(home, "person");
real.mkdirSync(person, { recursive: true });
if (!readDevice(paths)) writeJson(paths.device, { id: "0011223344556677", token: token || "cns_dev_test", account: "a@example.com", key: "a".repeat(24), base, name: "Test" });
const device = { ...readDevice(paths), base };

const drivers = Object.fromEntries(["claude", "chatgpt"].map((id) => {
  const driver = new FakeDriver(id, { pace: Number(pace) });
  driver.log = { push: ({ text }) => asked(JSON.stringify({ provider: id, text })) };
  const open = driver.open.bind(driver);
  /** "busy": the provider program has a process of its own, as the real ones do, and it ends only with its session. */
  driver.open = async (options) => {
    const session = await open(options);
    const [ask, close] = [session.ask.bind(session), session.close.bind(session)];
    let busy = null;
    session.ask = (text, ...more) => {
      if (/ busy /.test(text) && !busy) {
        busy = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", home], { detached: true, stdio: "ignore", cwd: options.workspace, env: { PATH: process.env.PATH, CLAUDE_CODE_TMPDIR: options.tmp } });
        own(busy.pid);
      }
      return ask(text, ...more);
    };
    session.close = () => { close(); busy?.kill("SIGKILL"); };
    return session;
  };
  return [id, driver];
}));
const app = new App({
  paths, device, drivers, naming: false, home: person, strain: { read: async () => null }, awake: { hold: () => () => {} },
  log: (event, data) => events(`${event} ${JSON.stringify(data)}`),
  link: { times: { firstWait: 10, longestWait: 60, spread: 0, tick: 200, silence: 3000, handshake: 2000, quiet: 1500, full: 30, longestFull: 100, rest: 100 } },
});
if (browser && !app.access.local().devices.length) app.access.begin("all", JSON.parse(browser));
if (browser && project) {
  if (!app.access.shown("", {}).folders.length) await app.access.addFolder(project);
}
app.runs.mayWarm = async () => true;
app.runs.slots = new Slots({ total: Number(slots) * 4 * 1024 ** 3, free: async () => 64 * 1024 ** 3, mains: async () => true });
app.runs.known = { at: now(), value: {} };

const state = () => ({
  running: app.runs.running.size, ready: app.runs.ready.size, leaving: app.runs.leaving.size, late: app.store.late.size, exchanges: app.link.exchanges.size,
  live: app.live.runs.size, tasks: app.runs.tasks.followers?.size, doors: app.runs.toolbox.server.doors.size,
  memory: process.memoryUsage(), handles: real.readdirSync("/dev/fd").length, cpu: process.cpuUsage(), up: app.link.up, folder: app.access.shown("", {}).folders[0]?.id,
});
process.on("message", async (message) => {
  // At this point the folder and copy.json are on disk, but the chat cannot use them yet.
  if (message.holdCopy) app.runs.projects.copies.begin = () => new Promise(() => {});
  if (message.arm !== undefined) left = message.arm;
  if (message.full !== undefined) full = message.full;
  if (message.clock !== undefined) ahead += message.clock;
  if (message.gc) globalThis.gc?.();
  if (message.guard) { app.checkLink(); app.runs.enforce(); app.store.flush(); app.runs.recover(); }
  if (message.state) process.send({ state: state(), n: message.state });
});
process.once("SIGTERM", async () => { await app.stop(); process.exit(0); });
process.once("disconnect", () => process.exit(1));
await app.start();
process.send({ ready: true });
