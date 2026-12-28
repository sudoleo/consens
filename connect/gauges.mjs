/**
 * How much of the computer is free right now, for the window Limits on the
 * page and its line in the sidebar: processor, memory and disk, three numbers
 * and no name. Only measured when somebody asks, and once for everybody.
 *
 * The memory is the sensor's (strain.mjs): what the system calls available,
 * and whether it struggles. Its share alone says nothing about that, a Mac
 * keeps its memory nearly full on purpose.
 */
import fs from "node:fs";
import os from "node:os";

const GB = 1024 ** 3;
/** The processor is told over so long: a glance at one moment jumps from 5 to 90 percent. */
const OVER = 8000;
/** The least that says anything, waited for where nobody has asked a moment ago. */
const LEAST = 400;
const FRESH = 5000;
/** Several windows and devices that look at the same time get the same answer. */
const SHARED = 1500;
/** The disk of a home folder in the network can take its time. */
const PATIENCE = 1500;
/** A system needs that much room for its updates and its swap, whatever the size of the disk. */
const DISK_LOW = 10 * GB;
const DISK_SHARE = 0.1;

const later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });
const statfs = () => fs.promises.statfs(os.homedir());

export class Gauges {
  constructor({ strain, cpus = os.cpus, disk = statfs, clock = Date.now, wait = later, patience = PATIENCE }) {
    Object.assign(this, { strain, cpus, room: disk, clock, wait, patience });
    this.samples = [];
  }

  /** `{cpu, memory, disk}`, null for what this system does not say. */
  now() {
    const at = this.clock();
    if (!this.said || at - this.at >= SHARED || at < this.at) {
      this.at = at;
      this.said = Promise.all([this.cpu(), this.memory(), this.disk()]).then(([cpu, memory, disk]) => ({ cpu, memory, disk }));
      this.said.catch(() => { this.said = null; });
    }
    return this.said;
  }

  sample() {
    const at = this.clock();
    let idle = 0, all = 0;
    for (const { times } of this.cpus()) {
      idle += times.idle;
      for (const time of Object.values(times)) all += time;
    }
    this.samples = [...this.samples.filter((one) => at >= one.at && at - one.at <= OVER), { at, idle, all }];
  }

  /** The free share of all cores together. */
  async cpu() {
    this.sample();
    if (this.samples.at(-1).at - this.samples[0].at < LEAST) {
      await this.wait(LEAST);
      this.sample();
    }
    const [first, last] = [this.samples[0], this.samples.at(-1)];
    const all = last.all - first.all;
    return all > 0 ? Math.round(Math.min(1, Math.max(0, (last.idle - first.idle) / all)) * 100) / 100 : null;
  }

  async memory() {
    const { strain } = this;
    if (this.clock() - strain.at >= FRESH) await strain.look();
    const { free = null, total = 0 } = strain.trail.at(-1) || {};
    return free === null || !(total > 0) ? null : { free: Math.round(free), total, state: strain.name };
  }

  async disk() {
    return diskSpace(this.room, this.wait, this.patience);
  }
}

export async function diskSpace(measure, wait = later, patience = PATIENCE) {
  const said = await Promise.race([measure().catch(() => null), wait(patience).then(() => null)]);
  if (!said) return null;
  const free = said.bavail * said.bsize, total = said.blocks * said.bsize;
  if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0 || free < 0 || free > total) return null;
  return { free, total, low: free < Math.min(DISK_LOW, total * DISK_SHARE) };
}
