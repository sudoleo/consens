/** `consens-connect doctor`: every part looked at from outside, so it also helps when the program does not run. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Access } from "./access.mjs";
import { CodexProgram } from "./programs.mjs";
import { newer } from "./update.mjs";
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
  const kind = await execute("/usr/bin/gsettings", ["get", "org.gnome.settings-daemon.plugins.power", "sleep-inactive-ac-type"], { timeout: 5000 });
  if (kind.code !== 0) return null;
  if (/nothing/.test(kind.stdout)) return 0;
  const { stdout } = await execute("/usr/bin/gsettings", ["get", "org.gnome.settings-daemon.plugins.power", "sleep-inactive-ac-timeout"], { timeout: 5000 });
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

const check = (id, state, key, values = {}, repair) => ({ id, state, key, values, ...(repair && { repair }) });
const line = ({ state, key, values }) => [state === "ok" ? true : state === "fail" ? false : null, key, values];

function pairing(paths, expected) {
  let key;
  try {
    const device = readDevice(paths, { strict: true });
    if (device && (!expected || device.token === expected.token)) return { device, row: check("account", "ok", "doctor.paired") };
    key = wasRevoked(paths) ? "status.revoked" : "unpaired";
  } catch (error) {
    key = error.code === "damaged" ? "doctor.pair_damaged" : "doctor.pair_read";
  }
  return { row: check("account", "fail", key, {}, "pair") };
}

function browser(device, key) {
  try {
    // A separate reader never initializes access.json or acts on a change of access.
    const access = new Access({ file: path.join(device.dir, "access.json"), device: device.id });
    const allowed = access.state.devices.some(entry => key == null || entry.id === key);
    if (allowed) return check("browser", "ok", "doctor.approved");
    const waiting = access.asked().some(entry => key == null || entry.id === key);
    return check("browser", "warn", waiting ? "doctor.waiting" : "doctor.unapproved", {}, "approve");
  } catch {
    return check("browser", "fail", "doctor.access_read");
  }
}

export function versionCheck(live) {
  const { available, result } = live?.update || {};
  const values = { version: live?.version || VERSION };
  const repair = newer(available, values.version) ? "update" : "";
  if (result === "rolled_back") return check("version", "warn", "doctor.rollback", values, repair);
  if (result === "failed") return check("version", "warn", "doctor.update_failed", values, repair);
  if (newer(available, values.version)) return check("version", "warn", "doctor.outdated", { ...values, available }, "update");
  return check("version", live?.online ? "ok" : "info", "doctor.program", values);
}

export async function startup(live, service) {
  if (!live) return check("service", "fail", "stopped");
  if (live.host === "desktop") {
    if (live.autostart === true) return check("service", "ok", "doctor.auto");
    return check("service", "warn", live.autostart === false ? "doctor.no_auto" : "doctor.check_auto", {}, "settings");
  }
  try {
    const status = service?.inspect ? await service.inspect() : { ok: service?.ours?.() ?? service?.installed?.() };
    if (status.ok) return check("service", "ok", "doctor.running");
    return serviceProblem(status.reason);
  } catch {
    return serviceProblem("permission");
  }
}

export function serviceProblem(reason) {
  const reasons = {
    other_installation: "doctor.other", desktop: "doctor.check_auto", disabled: "doctor.disabled", permission: "doctor.permission",
    disk_full: "doctor.no_space", scheduler: "doctor.scheduler", launchagent: "doctor.launchagent", systemd: "doctor.systemd",
    not_running: "doctor.not_running", busy: "doctor.busy",
  };
  const key = Object.hasOwn(reasons, reason) ? reasons[reason] : "doctor.manual";
  const repair = ["desktop", "disabled"].includes(reason) ? "settings" : ["other_installation", "disk_full"].includes(reason) ? "" : "service";
  return check("service", "warn", key, {}, repair);
}

function resetTime(status) {
  const time = value => typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  const known = [time(status.resets_at), ...(status.usage || []).filter(w => w.used >= 1).map(w => time(w.resets_at))];
  return Math.max(0, ...known.filter(t => t > Date.now() && t < 4102444800000));
}

/** The state belongs to the provider, never to the support report. Only known reasons and counts cross this boundary. */
export function planChecks(id, status, codex) {
  const { state, detail, attempt } = status || {};
  const name = CATALOG[id].name;
  const rows = [];
  const add = (part, tone, key, action, values) => rows.push(check(`${id}.${part}`, tone, `doctor.${key}`, { name, ...values }, action && `${id}.${action}`));
  const usable = ["ready", "limited"].includes(state);
  const updating = ["update_required", "update_manual", "update_failed"].includes(detail);
  const busy = ["signing_in", "installing"].includes(state);
  const missing = id === "chatgpt" ? codex === false : state === "absent";
  const missingReason = ["claude_missing", "network_unreachable"].includes(detail) ? detail
    : ["provider_busy", "provider_error", "cancelled"].includes(detail) ? "download" : "missing";
  if (detail === "claude_broken") add("program", "fail", detail, "manual");
  else if (state === "installing") add("program", "info", "installing");
  else if (missing) add("program", "warn", detail === "disk_full" ? "no_space" : missingReason, detail === "disk_full" ? "" : "install");
  else if (state && (updating || usable || state !== "error" || detail === "not_eligible")) add("program", "ok", "installed");
  else add("program", "info", "unknown");
  if (updating) add("version", "fail", detail, detail === "update_manual" ? "manual" : "update");
  else if (!missing && (usable || state === "signed_out")) add("version", "ok", "compatible");
  else add("version", "info", "unknown");

  if (id === "claude" && rows.at(-1).repair === "claude.update" && status.target) rows.at(-1).target = status.target;
  if (busy) add("login", "info", state === "installing" ? "unknown" : state);
  else if (attempt) {
    const why = loginMessage(attempt.detail);
    add("login", "warn", why, usable ? "switch" : "login");
  }
  else if (usable && (["browser_failed", "login_expired"].includes(detail) || (detail === "network_unreachable" && status.models?.length))) {
    add("login", "warn", detail, "switch");
  } else if (usable) add("login", "ok", "signed_in", "switch");
  else if (updating || (missing && id !== "chatgpt")) add("login", "info", "unknown");
  else if (["not_eligible", "plan_permission", "claude_api", "claude_free", "claude_plan_unknown", "account_unnamed"].includes(detail)) add("login", "fail", detail, "switch");
  else if (id === "gemini" && detail?.startsWith("verification_")) add("login", "fail", "verify", "verify");
  else if (state === "signed_out" || state === "absent") {
    const key = ["browser_failed", "login_expired", "network_unreachable"].includes(detail) ? detail : "signed_out";
    add("login", "warn", key, missing ? "" : "login");
  } else add("login", "fail", detail === "network_unreachable" ? detail : "provider_error", "refresh");

  const count = status?.models?.filter(model => model?.id).length || 0;
  if (usable && status.models_stale) add("models", "warn", "models_stale", "models");
  else if (usable && ["models_empty", "models_unavailable", "claude_models_unconfirmed", "network_unreachable"].includes(detail) && !count) add("models", "fail", detail, "models");
  else if (!usable || status.models === undefined) add("models", "info", "unknown");
  else if (!count) add("models", "fail", "models_empty", "models");
  else add("models", "ok", "models", "", { count });
  const until = usable && resetTime(status);
  const unknown = usable && status.usage?.some(row => row.used >= 1 && !row.resets_at);
  if (state === "limited" || until || unknown) add("limit", "warn", "limit", "another", until ? { until: new Date(until).toISOString() } : {});
  else if (usable && status.usage?.length) add("limit", "ok", "available");
  else add("limit", "info", "unknown");
  return rows;
}

async function reach(live, base, request) {
  if (live?.online) return check("server", "ok", "doctor.reach");
  const reached = await request(`${base}/static/connect/manifest.json`, { method: "HEAD", signal: AbortSignal.timeout(10_000) })
    .then(answer => answer.status >= 200 && answer.status < 400, () => false);
  return check("server", reached ? "ok" : "fail", reached ? "doctor.reach" : "doctor.no_reach");
}

async function sleepCheck(minutes) {
  const sleeps = await minutes().catch(() => null);
  if (sleeps === null) return check("sleep", "info", "doctor.sleep_unknown");
  return sleeps ? check("sleep", "info", "doctor.sleep", { minutes: sleeps }) : check("sleep", "ok", "doctor.no_sleep");
}

/** A missing program may only be looked for locally. Even starting a provider for its version can change the user's sign-in. */
function localPlan(id, paths, config) {
  try {
    if (id === "claude") {
      if (!config) return [null, "doctor.claude_settings"];
      return claudePrograms({ hint: config.claude }).next().value ? [null, "doctor.claude_found"] : [false, "state.absent.claude"];
    }
    if (id === "chatgpt") {
      const status = new ChatGPTAccount(paths.chatgpt).status();
      if (status.state === "ready") return [null, "doctor.chatgpt_login"];
      return [false, ...describe(id, status)];
    }
  } catch { /* No reliable local evidence. */ }
  return [false, ...describe(id, { state: "error", detail: "provider_error" })];
}

/** Select one row or one plan after an action, without probing unrelated parts. Only the terminal gets local details. */
export async function diagnose({ paths, service, base, drivers, request = globalThis.fetch, minutes = sleepMinutes, sandbox = sandboxReady,
  statfs = fs.promises.statfs, live, expected, key, only = "", terminal = false, codex = () => Boolean(new CodexProgram(paths.programs).command) }) {
  const wants = id => !only || id === only || id.startsWith(only + ".");
  const rows = [], local = [];
  const add = row => { if (wants(row.id)) rows.push(row); };
  const { device, row } = pairing(paths, expected);
  if (terminal) local.push([null, "doctor.version", { version: VERSION, node: process.versions.node, system: `${os.type()} ${os.release()} ${process.arch}` }]);
  add(row);
  if (!device && terminal) local.push(line(row));
  if (expected && !device) return { checks: [row] };
  if (live === undefined) live = await tell(paths, "status", { timeout: 5000 });
  if (wants("server")) {
    const server = await reach(live, device?.base || base, request);
    add(server);
    if (terminal && !live?.online) local.push(line(server));
  }
  if (wants("version")) add(versionCheck(live));
  if (device && wants("service")) add(await startup(live, service));
  if (device && wants("browser")) add(browser(device, key));
  if (terminal && device) {
    if (live?.keptOther) local.push([null, "doctor.copy_kept"]);
    if (live) local.push([live.online, live.online ? "status.online" : "status.offline", { account: device.account }]);
    for (const folder of pendingCopies(device)) local.push([null, "doctor.copy_pending", { folder }]);
    const saved = await savedSpace(device);
    if (saved) local.push([null, "doctor.recovery", saved]);
  }
  const settingsErrors = [];
  const config = wants("settings") ? settings(paths, settingsErrors) : null;
  for (const [, reason] of settingsErrors) add(check("settings", "fail", reason));
  if (terminal && !drivers && PROVIDERS.some(id => live?.providers?.[id])) local.push([null, "doctor.service_state"]);
  const cold = terminal && !live?.online && !live?.allowed?.length;
  const plans = drivers ? Object.keys(drivers) : !cold && live?.allowed ? PROVIDERS.filter(id => live.allowed.includes(id)) : plansOf(live);
  for (const id of plans) {
    if (only && id !== only && !only.startsWith(id + ".")) continue;
    let status = live?.providers?.[id];
    if (drivers) {
      try { status = await drivers[id].look(); }
      catch { status = { state: "error", detail: "provider_error" }; }
    }
    if (status?.path && path.isAbsolute(status.path) && !fs.existsSync(status.path)) {
      status = { state: "absent", detail: id === "claude" ? "claude_missing" : "" };
    }
    if (terminal) {
      if (!status) { local.push(localPlan(id, paths, config)); continue; }
      const failed = status.attempt || status.models_stale;
      local.push([failed ? false : status.state === "limited" ? null : status.state === "ready", ...describe(id, status)]);
    }
    const installed = id === "chatgpt" && (expected || status?.models) ? codex() : undefined;
    for (const result of planChecks(id, status, installed)) add(result);
  }
  if (terminal) {
    const shielded = await sandbox();
    local.push([shielded, shielded ? "doctor.sandbox" : "doctor.no_sandbox"]);
    if (!shielded && process.platform === "linux") local.push([null, "doctor.sandbox_linux"]);
    if (process.platform === "darwin") local.push([null, "doctor.lid"]);
  }
  if (wants("sleep")) add(await sleepCheck(minutes));
  const folders = { home: paths.home, ...(device && { chats: path.join(device.dir, "chats") }), files: paths.files };
  const places = Object.keys(folders).filter(place => wants(`disk.${place}`));
  rows.push(...await Promise.all(places.map(async place => {
    const [good, reason, values] = await disk(place, folders[place], statfs);
    return check(`disk.${place}`, good ? "ok" : reason === "doctor.disk_low" ? "warn" : "fail", reason, values);
  })));
  return { checks: rows, ...(terminal && { local }) };
}

export async function examine(options) {
  const { checks, local } = await diagnose({ ...options, terminal: true });
  for (const row of checks) {
    if (row.id === "account" || row.id === "server" || row.key === "doctor.unknown") continue;
    if (row.values.name && local.some(([, key, values]) => key === row.key && values?.name === row.values.name)) continue;
    const value = line(row);
    if (row.key === "doctor.disk_low") value[0] = false;
    local.push(value);
  }
  return local;
}

/** The plans to speak of. One that `waits` (catalog.mjs) is not mentioned to anybody consens has not opened it for. */
export const plansOf = (live) => PROVIDERS.filter((id) => !CATALOG[id].waits || Boolean(live?.allowed?.includes(id)));

const explained = ["claude_models_unconfirmed", "models_empty", "models_unavailable", "models_stale", "browser_failed", "login_expired", "network_unreachable",
  "claude_api", "claude_free", "claude_plan_unknown", "claude_missing", "claude_broken", "update_manual", "update_failed", "plan_permission", "provider_busy"];
const loginMessage = detail => detail === "cancelled" ? "cancelled" : detail === "disk_full" ? "no_space"
  : explained.includes(detail) || detail === "not_eligible" ? detail : "provider_error";

/** The message for one plan's state, for `status` and `doctor` alike. */
export function describe(id, { state, detail, account, path: file, attempt, models_stale: stale }, platform = process.platform) {
  const values = { name: CATALOG[id].name, account: account ? `, ${account}` : "", detail };
  if (attempt) return [`doctor.${loginMessage(attempt.detail)}`, values];
  if (stale) return ["doctor.models_stale", values];
  if (state === "absent" && detail === "provider_busy") return ["doctor.download", values];
  if (explained.includes(detail)) return [`doctor.${detail}`, values];
  if (detail === "account_unnamed") return [`state.${detail}.${id}`, values];
  if (id === "claude" && state === "signed_out") {
    const windows = platform === "win32";
    const native = path.join(os.homedir(), ".local", "bin", windows ? "claude.exe" : "claude");
    if (typeof file === "string" && !/[\p{C}\u2018\u2019\u201a\u201b]/u.test(file) && (windows ? path.win32 : path.posix).isAbsolute(file)) {
      values.login = windows ? `& ${/[/\\]cli\.js$/i.test(file) ? "node " : ""}'${file.replaceAll("'", "''")}' auth login` : `'${file.replaceAll("'", "'\\''")}' auth login`;
    } else values.login = !fs.existsSync(native) ? "claude auth login"
      : windows ? '& "$HOME/.local/bin/claude.exe" auth login' : "~/.local/bin/claude auth login";
  }
  if (["absent", "signed_out"].includes(state)) return [`state.${state}.${id}`, values];
  if (id === "gemini" && detail === "update_required") return [`state.${detail}.${id}`, values];
  if (["update_required", "not_eligible"].includes(detail)) return [`state.${detail}`, values];
  return [`state.${state}`, values];
}
