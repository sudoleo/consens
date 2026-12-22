/** What this program may take from the computer: the person's own programs come first. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { run } from "./process.mjs";

const GB = 1024 ** 3;
export const WARM_TOTAL = 12 * GB;
export const WARM_FREE = 3 * GB;

let told = null;
/** The desktop app knows from the system whether the computer is plugged in; on Windows nothing else tells us cheaply. */
export function setPower(mains) {
  told = mains;
}

export async function pluggedIn({ platform = process.platform, execute = run, supplies = "/sys/class/power_supply" } = {}) {
  if (told !== null) return told;
  if (platform === "darwin") return /'AC Power'/.test((await execute("/usr/bin/pmset", ["-g", "batt"], { timeout: 3000 })).stdout);
  if (platform !== "linux") return false;
  const read = (name, file) => fs.readFileSync(path.join(supplies, name, file), "utf8").trim();
  try {
    const all = fs.readdirSync(supplies);
    return !all.some((name) => read(name, "type") === "Battery") || all.some((name) => read(name, "type") === "Mains" && read(name, "online") === "1");
  } catch {
    return false;
  }
}

/** macOS counts nearly everything as used, so its own judgement in percent is asked instead. */
export async function freeMemory({ platform = process.platform, execute = run, total = os.totalmem(), free = os.freemem } = {}) {
  if (platform !== "darwin") return free();
  const { stdout } = await execute("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level"], { timeout: 3000 });
  return (total * (Number(stdout) || 0)) / 100;
}

export const SECOND_FREE = 2 * GB;

/** Whether a second provider program may run beside the one that works. */
export const roomForSecond = async ({ free = freeMemory } = {}) => await free() >= SECOND_FREE;

/** Whether a provider program may stay ready for the next question. A weak or unplugged computer gets its memory back at once. */
export async function mayStayWarm({ total = os.totalmem(), free = freeMemory, mains = pluggedIn } = {}) {
  return total >= WARM_TOTAL && await free() >= WARM_FREE && mains();
}
