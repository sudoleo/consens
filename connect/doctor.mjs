/** `consens-connect doctor`: every part looked at from outside, so it also helps when the program does not run. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { tell } from "./control.mjs";
import { diskSpace } from "./gauges.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { readDevice, wasRevoked } from "./pair.mjs";
import { readJson } from "./paths.mjs";
import { CATALOG, PROVIDERS } from "./providers/catalog.mjs";
import { claudePrograms } from "./providers/claude.mjs";
import { sandboxReady } from "./providers/index.mjs";
import { ChatGPTAccount } from "./providers/siwc.mjs";
import { run, system } from "./process.mjs";
import { VERSION } from "./version.mjs";

/** Minutes until the computer sleeps by itself when plugged in, 0 for never, null where the system does not say. */
export async function sleepMinutes({ platform = process.platform, execute = run } = {}) {
  if (platform === "darwin") {
    const { stdout } = await execute("/usr/bin/pmset", ["-g", "custom"], { timeout: 5000 });
    const plugged = stdout.split(/^AC Power:/m)[1]?.split(/^\S/m)[0] || "";
    const found = /^\s*sleep\s+(\d+)/m.exec(plugged);
    return found ? Number(found[1]) : null;
  }
  if (platform === "win32") {
    const { stdout } = await execute(system("powercfg"), ["/query", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE"], { timeout: 5000 });
    // The words around the numbers are translated; the last two are always plugged in and battery.
    const values = [...stdout.matchAll(/0x([0-9a-f]{8})/gi)].map((match) => Number.parseInt(match[1], 16));
    return values.length >= 2 ? Math.round(values.at(-2) / 60) : null;
  }
  const kind = await execute("gsettings", ["get", "org.gnome.settings-daemon.plugins.power", "sleep-inactive-ac-type"], { timeout: 5000 });
  if (kind.code !== 0) return null;
  if (/nothing/.test(kind.stdout)) return 0;
  const { stdout } = await execute("gsettings", ["get", "org.gnome.settings-daemon.plugins.power", "sleep-inactive-ac-timeout"], { timeout: 5000 });
  const seconds = Number(/(\d+)\s*$/.exec(stdout)?.[1]);
  return Number.isFinite(seconds) ? Math.round(seconds / 60) : null;
}

/** The service can be stopped. Read only the paired account's local records. */
function pendingCopies(device) {
  const dir = path.join(device.dir, "copies");
  const pending = [];
  let ids;
  try {
    ids = fs.readdirSync(dir);
  } catch (error) {
    return error.code === "ENOENT" ? [] : ["?"];
  }
  for (const id of ids) {
    if (!/^[0-9a-f]{16}$/.test(id)) continue;
    try {
      const copy = readJson(path.join(dir, id, "copy.json"));
      if (!copy?.pending && !copy?.going) continue;
      const name = path.basename(copy.folder);
      const aside = path.join(path.dirname(copy.folder), `.${name}.leaving`);
      const moved = copy.going && fs.lstatSync(aside, { throwIfNoEntry: false })?.isDirectory()
        && (sameFolder(copy.made, identityOf(aside)) || !fs.existsSync(copy.folder));
      pending.push((moved ? path.basename(aside) : name).replace(/[\p{C}]/gu, ""));
    } catch { pending.push(id); }
  }
  return pending;
}

// Inspect the private recovery folder only on an explicit diagnostic.
async function savedSpace(device) {
  let size = 0;
  try {
    // Resolve the account first, including its Windows short name. The
    // recovery folder itself and its children must not be links.
    const root = path.join(await fs.promises.realpath(device.dir), "recovery"), todo = [root];
    while (todo.length) {
      const dir = todo.pop();
      if (await fs.promises.realpath(dir) !== dir) return null;
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) todo.push(file);
        else if (entry.isFile()) size += (await fs.promises.lstat(file)).size;
      }
    }
    return size ? { folder: root, size: Math.ceil(size / 1048576) } : null;
  } catch { return null; }
}

/** An absent folder would be created on its nearest ancestor's drive. A broken link must never fall back to that drive. */
async function storageFolder(target) {
  let dir = target;
  for (;;) {
    try {
      await fs.promises.lstat(dir);
      break;
    } catch (error) {
      const parent = path.dirname(dir);
      if (error.code !== "ENOENT" || parent === dir) throw error;
      dir = parent;
    }
  }
  const real = await fs.promises.realpath(dir);
  if (!(await fs.promises.stat(real)).isDirectory()) throw new Error("not a folder");
  // A missing volume may leave only its mount parent, e.g. /Volumes on the system disk.
  if (dir !== target) await fs.promises.access(real, fs.constants.W_OK | fs.constants.X_OK);
  return real;
}

async function disk(place, dir, statfs) {
  const space = await diskSpace(async () => statfs(await storageFolder(dir)));
  if (!space) return [false, "doctor.disk_unknown", { place }];
  if (!space.free) return [false, "doctor.disk_full", { place }];
  const mib = Math.floor(space.free / 1024 ** 2);
  return [!space.low, space.low ? "doctor.disk_low" : "doctor.disk", { place, free: mib ? `${mib} MiB` : "<1 MiB" }];
}

function settings(paths, found) {
  try {
    const file = fs.lstatSync(paths.settings, { throwIfNoEntry: false });
    if (!file) return {};
    const target = file.isSymbolicLink() ? fs.statSync(paths.settings) : file;
    if (!target.isFile()) {
      found.push([false, "doctor.settings_read"]);
      return null;
    }
    const value = readJson(paths.settings, {});
    if (value && typeof value === "object" && !Array.isArray(value) && (value.claude == null || typeof value.claude === "string")) return value;
    found.push([false, "doctor.settings_damaged"]);
  } catch (error) {
    found.push([false, error.code === "damaged" ? "doctor.settings_damaged" : "doctor.settings_read"]);
  }
  return null;
}

/** Running provider programs can create sessions or rotate tokens. Without the service, report only local evidence. */
async function provider(id, paths, config, live, drivers) {
  try {
    let status;
    if (drivers) status = await drivers[id].look();
    else if (live?.providers?.[id]) status = live.providers[id];
    else if (id === "claude") {
      if (!config) return [null, "doctor.claude_settings"];
      const found = claudePrograms({ hint: config.claude }).next().value;
      return found ? [null, "doctor.claude_found"] : [false, "state.absent.claude"];
    } else if (id === "chatgpt") {
      status = new ChatGPTAccount(paths.chatgpt).status();
      if (status.state === "ready") return [null, "doctor.chatgpt_login"];
    } else status = { state: "error", detail: "provider_error" };
    return [status.state === "limited" ? null : status.state === "ready", ...describe(id, status)];
  } catch {
    return [false, ...describe(id, { state: "error", detail: "provider_error" })];
  }
}

/** Lines of [good, message key, values]; `good` null is only information. */
export async function examine({ paths, service, base, drivers, request = globalThis.fetch, minutes = sleepMinutes, sandbox = sandboxReady, statfs = fs.promises.statfs }) {
  const found = [[null, "doctor.version", { version: VERSION, node: process.versions.node, system: `${os.type()} ${os.release()} ${process.arch}` }]];
  let device;
  try {
    device = readDevice(paths, { strict: true });
    if (!device) found.push([false, wasRevoked(paths) ? "status.revoked" : "unpaired"]);
  } catch (error) {
    found.push([false, error.code === "damaged" ? "doctor.pair_damaged" : "doctor.pair_read"]);
  }
  const live = await tell(paths, "status", { timeout: 5000 });
  if (device && !live) found.push([false, "stopped"]);
  if (device && live) {
    if (live.keptOther) found.push([null, "doctor.copy_kept"]);
    found.push(service.installed() ? [true, "doctor.running"] : [null, "doctor.manual"]);
    found.push(live.online ? [true, "status.online", { account: device.account }] : [false, "status.offline", { account: device.account }]);
  }
  if (device) {
    for (const folder of pendingCopies(device)) found.push([null, "doctor.copy_pending", { folder }]);
    const saved = await savedSpace(device);
    if (saved) found.push([null, "doctor.recovery", saved]);
  }
  if (!live?.online) {
    const reached = await request(`${device?.base || base}/static/connect/manifest.json`, { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then((answer) => answer.status < 500, () => false);
    found.push([reached, reached ? "doctor.reach" : "doctor.no_reach"]);
  }
  const config = settings(paths, found);
  if (!drivers && PROVIDERS.some(id => live?.providers?.[id])) found.push([null, "doctor.service_state"]);
  for (const id of drivers ? Object.keys(drivers) : plansOf(live)) found.push(await provider(id, paths, config, live, drivers));
  const shielded = await sandbox();
  found.push([shielded, shielded ? "doctor.sandbox" : "doctor.no_sandbox"]);
  if (!shielded && process.platform === "linux") found.push([null, "doctor.sandbox_linux"]);
  const sleeps = await minutes().catch(() => null);
  if (sleeps !== null) found.push(sleeps ? [null, "doctor.sleep", { minutes: sleeps }] : [null, "doctor.no_sleep"]);
  if (process.platform === "darwin") found.push([null, "doctor.lid"]);
  const checks = [disk("home", paths.home, statfs)];
  if (device) checks.push(disk("chats", path.join(device.dir, "chats"), statfs));
  checks.push(disk("files", paths.files, statfs));
  found.push(...await Promise.all(checks));
  return found;
}

/** The plans to speak of. One that `waits` (catalog.mjs) is not mentioned to anybody consens has not opened it for. */
export const plansOf = (live) => PROVIDERS.filter((id) => !CATALOG[id].waits || Boolean(live?.allowed?.includes(id)));

/** The message for one plan's state, for `status` and `doctor` alike. */
export function describe(id, { state, detail, account }) {
  const values = { name: CATALOG[id].name, account: account ? `, ${account}` : "", detail };
  if (detail === "account_unnamed") return [`state.${detail}.${id}`, values];
  if (id === "claude" && state === "signed_out") {
    const windows = process.platform === "win32";
    const native = path.join(os.homedir(), ".local", "bin", windows ? "claude.exe" : "claude");
    values.login = !fs.existsSync(native) ? "claude auth login"
      : windows ? '& "$HOME/.local/bin/claude.exe" auth login' : "~/.local/bin/claude auth login";
  }
  if (["absent", "signed_out"].includes(state)) return [`state.${state}.${id}`, values];
  if (id === "gemini" && detail === "update_required") return [`state.${detail}.${id}`, values];
  if (["update_required", "not_eligible"].includes(detail)) return [`state.${detail}`, values];
  return [`state.${state}`, values];
}
