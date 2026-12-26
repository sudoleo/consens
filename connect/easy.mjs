/**
 * "Go easy on this computer" (docs/connect.md, "Rechner schonen"): the person's
 * own choice for this computer, off until they make it, and the same on every
 * device because it is kept here. On, less goes on at once and what nobody uses
 * is closed sooner, before the memory runs short. What the computer does by
 * itself then (strain.mjs, relief.mjs) is another thing and always on.
 *
 * What it costs is time, so the times something waited for it are counted, for
 * the day and as numbers alone: how often and how long, not what.
 */
import { readJson, writeJson } from "./paths.mjs";

/** Nobody notices less, and it would only blow up the number. */
const LEAST = 500;

const dayOf = (time) => { const day = new Date(time); return [day.getFullYear(), day.getMonth() + 1, day.getDate()].join("-"); };
const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

export class Easy {
  constructor({ file, clock = Date.now, log = () => {} }) {
    Object.assign(this, { file, clock, log });
    const { on, day, times, ms } = readJson(file, null, { damaged: null }) || {};
    this.on = on === true;
    this.kept = { day: typeof day === "string" ? day : "", times: number(times), ms: number(ms) };
  }

  /** Throws where it cannot be written down: a choice that is gone after the next start was none. */
  set(on) {
    writeJson(this.file, { on, ...this.today });
    this.on = on;
  }

  get today() {
    const day = dayOf(this.clock());
    return this.kept.day === day ? this.kept : { day, times: 0, ms: 0 };
  }

  /** Something waited `ms` because of it. */
  waited(ms) {
    if (!(ms >= LEAST)) return;
    const { day, times, ms: before } = this.today;
    this.kept = { day, times: times + 1, ms: before + Math.round(ms) };
    try {
      writeJson(this.file, { on: this.on, ...this.kept });
    } catch (error) {
      this.log("easy_unsaved", { error: error.code || error.name });
    }
  }

  shown() {
    const { times, ms } = this.today;
    return { on: this.on, times, ms };
  }
}
