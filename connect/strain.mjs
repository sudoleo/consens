/**
 * Whether the computer struggles: "good", "tight" or "critical". Read from what
 * its system says itself, and only ever read. What cannot be read counts as
 * good, so that nobody is warned of something that is not there.
 *
 * How much memory is free says little. macOS can call 40 percent free while it
 * already warns its programs, and a swap file that is nearly full may only hold
 * what nobody has touched for days. What counts is the system's own warning,
 * how fast the swap grows, and how fast the free memory goes. A busy processor
 * is no emergency: everything this program starts runs behind the person's own.
 */
import fs from "node:fs";
import os from "node:os";

import { POWERSHELL, run } from "./process.mjs";

const MB = 1024 ** 2;
const GB = 1024 ** 3;
export const LEVELS = ["good", "tight", "critical"];

/** How far back the readings go that say what grows. */
const TRAIL = 40_000;
/** A growth is only believed over so long: the system swaps in bursts. */
const ENOUGH = 10_000;
const SWAP_GROWS = 10 * MB;
const SWAP_RACES = 50 * MB;
const SWAP_RESTS = 2 * MB;
/** The volume the swap lies on. Once it is full, macOS asks the person to end programs. */
const DISK_LOW = 3 * GB;
/** Share of time in which programs of Linux stood still for want of memory, over ten seconds. */
const STALLS = 10;
const STALLS_ALL = 20;
/** The free memory would be used up within that time if it went on like this. */
const SOON = 8000;
/** Only a fall of so much of the whole memory is one: a program that starts takes a gulp as well. */
const FALL = 0.1;
/** More work in line than that per core is felt in every click. */
const BUSY_CORES = 2;

const TIMES = {
  /** Until it is taken for over. A state that comes and goes would only be a nuisance. */
  calms: 30_000, eases: 10_000,
  /** How often the computer is looked at: with nothing of ours open, with something open, and while an answer works or the computer struggles. */
  idle: 60_000, open: 15_000, working: 5000,
  /** For the second look at a bad reading, and while it is critical. */
  again: 2000, critical: 3000,
};
/** Linux only reads two small files. */
const WORKING_CHEAP = 2000;
const PATIENCE = 3000;
const COMMIT_EVERY = 30_000;

const number = (text) => { const value = Number(text); return Number.isFinite(value) ? value : null; };
const sized = (text, name) => {
  const [, value, unit] = new RegExp(`${name} = ([\\d.,]+)([KMGT])`).exec(text) || [];
  return value ? Number(value.replace(",", ".")) * 1024 ** ("KMGT".indexOf(unit) + 1) : null;
};

/** One reading of a Mac. The words of `sysctl` are the same in every language, its decimal sign is not. */
export function readMac(text, { total, disk = null }) {
  const said = (name) => number(new RegExp(`${name}: (\\d+)`).exec(text)?.[1] ?? NaN);
  const share = said("kern.memorystatus_level");
  return { total, free: share === null ? null : (total * share) / 100, warned: said("kern.memorystatus_vm_pressure_level"), swap: sized(text, "used"), disk };
}

export function readLinux({ meminfo = "", pressure = "" }, { total }) {
  const kb = (name) => { const found = number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1] ?? NaN); return found === null ? null : found * 1024; };
  const stalled = (name) => number(new RegExp(`^${name} avg10=([\\d.]+)`, "m").exec(pressure)?.[1] ?? NaN);
  const [size, left] = [kb("SwapTotal"), kb("SwapFree")];
  return { total: kb("MemTotal") || total, free: kb("MemAvailable"), swap: size === null || left === null ? null : size - left, room: left, some: stalled("some"), full: stalled("full") };
}

/** `commit`: what Windows can still promise its programs, of `limit`. */
export const readWindows = ({ free, commit = null, limit = null }, { total }) => ({ total, free, commit, limit });

const COMMIT = "$o = Get-CimInstance Win32_OperatingSystem; '{0} {1}' -f $o.FreeVirtualMemory, $o.TotalVirtualMemorySize";

/** Returns the function that takes one reading of this computer. */
export function reader({ platform = process.platform, execute = run, total = os.totalmem(), free = os.freemem, clock = Date.now } = {}) {
  const load = () => (platform === "win32" ? 0 : os.loadavg()[0] / os.availableParallelism());
  const file = (name) => { try { return fs.readFileSync(name, "utf8"); } catch { return ""; } };
  if (platform === "darwin") {
    return async () => {
      const { stdout } = await execute("/usr/sbin/sysctl", ["kern.memorystatus_level", "kern.memorystatus_vm_pressure_level", "vm.swapusage"], { env: { LC_ALL: "C" }, timeout: PATIENCE });
      let disk = null;
      try {
        const { bavail, bsize } = fs.statfsSync("/System/Volumes/VM");
        disk = bavail * bsize;
      } catch { /* an older system keeps it elsewhere */ }
      return { ...readMac(stdout, { total, disk }), load: load() };
    };
  }
  if (platform === "linux") return async () => ({ ...readLinux({ meminfo: file("/proc/meminfo"), pressure: file("/proc/pressure/memory") }, { total }), load: load() });
  if (platform !== "win32") return async () => ({ total, load: 0 });
  let known = { at: 0, commit: null, limit: null };
  return async () => {
    const now = free();
    // It takes a program of its own, so it is only asked once the memory runs low.
    if (now < total / 5 && clock() - known.at >= COMMIT_EVERY) {
      const { stdout } = await execute(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", COMMIT], { timeout: 4 * PATIENCE });
      const [, left, all] = /^(\d+) (\d+)\s*$/.exec(stdout) || [];
      known = { at: clock(), commit: left ? Number(left) * 1024 : null, limit: all ? Number(all) * 1024 : null };
    }
    return { ...readWindows({ free: now, ...(now < total / 5 ? { commit: known.commit, limit: known.limit } : {}) }, { total }), load: 0 };
  };
}

/** How much `name` changed per second, over as long as the readings go back and `least` at the least, null for unknown. */
function pace(trail, name, least = ENOUGH) {
  const last = trail.at(-1);
  const first = trail.find((one) => one[name] !== null && one[name] !== undefined);
  if (!first || last[name] === null || last[name] === undefined || last.at - first.at < least) return null;
  return ((last[name] - first[name]) / (last.at - first.at)) * 1000;
}

/**
 * What the readings say, the latest last: `level` 0 to 2, `sudden` where there
 * is no time to look twice, and `calm` where nothing gets worse right now.
 */
export function judge(trail) {
  const seen = trail.at(-1);
  const { total, free = null, warned = null, disk = null, some = null, full = null, room = null, commit = null, limit = null, load = 0 } = seen;
  const swapping = pace(trail, "swap");
  const low = (share, most) => free !== null && free < Math.min(total * share, most);
  const promised = commit !== null && limit ? commit / limit : 1;
  // Of the last few looks only: what fell half a minute ago has stopped falling.
  const recent = trail.filter(({ at }) => seen.at - at <= ENOUGH);
  const falls = pace(recent, "free", 1000);
  const fell = recent.length > 1 && recent[0].free - free >= total * FALL;
  const sudden = Boolean(fell && falls < 0 && (free - total * 0.05) / -falls * 1000 <= SOON);
  const struggles = warned >= 2;
  const critical = warned >= 4 || (struggles && swapping >= SWAP_RACES) || (struggles && disk !== null && disk < DISK_LOW && swapping >= SWAP_RESTS)
    || (some !== null && full >= STALLS_ALL) || (warned === null && ((room !== null && low(0.04, GB) && room < 256 * MB) || (limit && (promised < 0.03 || low(0.03, GB)))));
  const tight = critical || sudden || struggles || swapping >= SWAP_GROWS || some >= STALLS || (warned === null && low(0.08, 2 * GB)) || promised < 0.08;
  const calm = !critical && !sudden && !fell && swapping !== null && swapping < SWAP_RESTS && !(some >= STALLS) && load < BUSY_CORES;
  return { level: critical ? 2 : tight ? 1 : 0, sudden, calm };
}

export class Strain {
  /**
   * `read` takes one reading. `busy()` says what this program has going on:
   * 2 an answer works or waits, 1 something of it is open, 0 nothing. `onLook`
   * hears of every look at which the computer struggles and of the first at
   * which it no longer does, and of all of them while `always()`.
   */
  constructor({ platform = process.platform, read = reader({ platform }), busy = () => 0, clock = Date.now, log = () => {}, onLook = () => {}, always = () => false, times = {} } = {}) {
    Object.assign(this, { read, busy, clock, log, onLook, always });
    this.times = { ...TIMES, ...(platform === "linux" ? { working: WORKING_CHEAP } : {}), ...times };
    this.trail = [];
    this.level = 0;
    this.calm = true;
    /** When this state began, and when the computer was last looked at. */
    this.since = 0;
    this.at = 0;
    this.hinted = false;
    this.better = 0;
  }

  get name() { return LEVELS[this.level]; }

  start() {
    this.going = true;
    this.next(0);
  }

  stop() {
    this.going = false;
    clearTimeout(this.timer);
  }

  /** Something of ours begins, so the next look must not be a minute away. */
  wake() {
    if (this.going && !this.looking && this.due - this.clock() > this.delay) this.next(this.delay);
  }

  get delay() {
    const busy = this.busy();
    const { critical, again, working, open, idle } = this.times;
    // When nothing of ours can be released, wake() will shorten the wait as soon as an answer or project starts.
    if (this.level === 2) return busy ? critical : open;
    if (this.hinted) return again;
    if (busy > 1 || (this.level && !this.calm)) return busy ? working : open;
    return busy ? open : idle;
  }

  next(delay = this.delay) {
    clearTimeout(this.timer);
    if (!this.going) return;
    this.due = this.clock() + delay;
    this.timer = setTimeout(() => this.look(), delay);
    this.timer.unref();
  }

  /** Never fails. Whoever asks while a look is under way gets that one. */
  look() {
    this.looking ||= this.read().catch(() => null).then((seen) => this.take(seen || { total: 0 })).catch((error) => this.log("strain_failed", { error: error.code || error.name }))
      .finally(() => { this.looking = null; this.next(); });
    return this.looking;
  }

  /** How it stands right now, for whoever is about to do something that cannot be taken back. */
  async still() {
    const seen = await this.read().catch(() => null);
    return seen ? judge([...this.trail, { ...seen, at: this.clock() }]).level : 0;
  }

  async take(seen) {
    const at = this.clock();
    this.at = at;
    // A computer that slept, or a clock that was set, has no growth to show for it.
    const last = this.trail.at(-1);
    if (last && (at < last.at || at - last.at > TRAIL)) this.trail = [];
    this.trail = [...this.trail.filter((one) => at - one.at <= TRAIL), { ...seen, at }];
    const { level, sudden, calm } = judge(this.trail);
    const before = this.level;
    if (level > before) {
      this.better = 0;
      // One bad reading may be a hiccup, but not what the system calls critical, nor a fall nobody could stop at a second look.
      if (level === 2 || sudden || this.hinted) this.turn(level, at);
      else this.hinted = true;
    } else {
      this.hinted = false;
      if (level === before) this.better = 0;
      else {
        this.better ||= at;
        if (at - this.better >= (before === 2 ? this.times.eases : this.times.calms)) this.turn(before === 2 ? 1 : 0, at);
      }
    }
    if (this.level && !calm) this.worse = at;
    this.calm = !this.level || (calm && at - (this.worse || 0) >= this.times.calms / 2);
    if (this.level || before || this.always()) await this.onLook(this);
  }

  turn(level, at) {
    this.level = level;
    this.since = at;
    this.better = 0;
    this.hinted = false;
    this.log("strain", { level: this.name });
  }
}
