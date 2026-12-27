/** `consens-connect doctor`: every part looked at from outside, so it also helps when the program does not run. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { tell } from "./control.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { readDevice, wasRevoked } from "./pair.mjs";
import { readJson } from "./paths.mjs";
import { CodexProgram } from "./programs.mjs";
import { RealChatGPT, RealClaude, sandboxReady } from "./providers/index.mjs";
import { run, system } from "./process.mjs";
import { VERSION } from "./version.mjs";

export const NAMES = { claude: "Claude", chatgpt: "ChatGPT" };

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

/** Lines of [good, message key, values]; `good` null is only information. */
export async function examine({ paths, service, base, drivers, request = globalThis.fetch, minutes = sleepMinutes, sandbox = sandboxReady }) {
  const found = [[null, "doctor.version", { version: VERSION, node: process.versions.node, system: `${os.type()} ${os.release()} ${process.arch}` }]];
  const device = readDevice(paths);
  const live = await tell(paths, "status", { timeout: 5000 });
  if (!device) found.push([false, wasRevoked(paths) ? "status.revoked" : "unpaired"]);
  else if (!live) found.push([false, "stopped"]);
  else {
    if (live.keptOther) found.push([null, "doctor.copy_kept"]);
    found.push(service.installed() ? [true, "doctor.running"] : [null, "doctor.manual"]);
    found.push(live.online ? [true, "status.online", { account: device.account }] : [false, "status.offline", { account: device.account }]);
  }
  if (device) for (const folder of pendingCopies(device)) found.push([null, "doctor.copy_pending", { folder }]);
  if (!live?.online) {
    const reached = await request(`${device?.base || base}/static/connect/manifest.json`, { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then((answer) => answer.status < 500, () => false);
    found.push([reached, reached ? "doctor.reach" : "doctor.no_reach"]);
  }
  const own = drivers || { claude: new RealClaude({ paths }), chatgpt: new RealChatGPT({ paths, program: new CodexProgram(paths.programs) }) };
  for (const [id, driver] of Object.entries(own)) {
    const state = await driver.look().catch(() => ({ state: "error", detail: "provider_error" }));
    found.push([state.state === "ready", ...describe(id, state)]);
  }
  const shielded = await sandbox();
  found.push([shielded, shielded ? "doctor.sandbox" : "doctor.no_sandbox"]);
  if (!shielded && process.platform === "linux") found.push([null, "doctor.sandbox_linux"]);
  const sleeps = await minutes().catch(() => null);
  if (sleeps !== null) found.push(sleeps ? [null, "doctor.sleep", { minutes: sleeps }] : [null, "doctor.no_sleep"]);
  if (process.platform === "darwin") found.push([null, "doctor.lid"]);
  return found;
}

/** The message for one plan's state, for `status` and `doctor` alike. */
export function describe(id, { state, detail, account }) {
  const values = { name: NAMES[id], account: account ? `, ${account}` : "", detail };
  if (["absent", "signed_out"].includes(state)) return [`state.${state}.${id}`, values];
  if (["update_required", "not_eligible"].includes(detail)) return [`state.${detail}`, values];
  return [`state.${state}`, values];
}
