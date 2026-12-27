/**
 * Wake-up times that outlive sleep and a restart. Whoever needs one names a
 * `kind` and hears of its alarms:
 *
 *   clock.on("kind", { ring({ id, at, late, data }), missed({ id, at, late, data }), turned() })
 *   clock.set({ id, kind, at, grace, data })     at and grace in ms; the same id replaces
 *   clock.drop(id)    clock.get(id)    clock.of(kind)
 *
 * With `kept: false` it is in no file: for whoever keeps the time itself and
 * sets the alarm anew after a restart (planned.mjs).
 *
 * An alarm rings once or is missed once, never both: it leaves the file before
 * anybody hears of it, so a program that dies meanwhile does not do its work
 * twice. With `stays` in `on` the alarms of a kind are dropped by whoever hears
 * them, or set anew: a program that dies before that hears of them again, so
 * this is for work that shows by itself whether it is done. What is more than `grace` late, because the computer slept or was off,
 * is missed and not made up for. `turned` says that the clock was set back or
 * the time zone is another one, so times worked out from them count no more.
 *
 * Register with `on` before `start()`. An alarm whose kind nobody knows stays
 * until it is long over. A dropped one is quiet from then on, also where the
 * disk does not take that: `drop` says so, and it is written down as soon as it can be.
 */
import { forgetIn, readJson, writeJson } from "./paths.mjs";

/** A timer stands still while the computer sleeps, so the time is looked at this often. */
const LOOK = 30_000;
/** As late as anything may be unless it says otherwise. */
export const GRACE = 2 * 3600_000;
const BACK = 60_000;
const UNKNOWN_FOR = 30 * 86_400_000;
const named = (id) => typeof id === "string" && /^[\w:.-]{1,120}$/.test(id);

/** The computer's time zone as it is now. Node keeps the one it began with until the variable is touched. */
export function zoneNow(env = process.env) {
  if (!env.TZ) {
    delete env.TZ;
    // Querying just the system zone avoids constructing a date formatter on every tick.
    if (globalThis.Temporal?.Now?.timeZoneId) return Temporal.Now.timeZoneId();
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export class Clock {
  constructor({ file, now = Date.now, zone = zoneNow, look = LOOK, log = () => {} }) {
    Object.assign(this, { file, now, zone, look, log, kinds: new Map(), alarms: new Map(), running: false, owed: false, rung: new WeakSet(), hearing: new Set() });
    // Whoever set an alarm knows what it was for and sets it again.
    const known = readJson(file, null, { damaged: null });
    this.known = typeof known?.zone === "string" ? known.zone : "";
    for (const alarm of Array.isArray(known?.alarms) ? known.alarms : []) {
      if (named(alarm?.id) && typeof alarm.kind === "string" && Number.isFinite(alarm.at)) this.alarms.set(alarm.id, alarm);
    }
  }

  on(kind, { ring, missed = () => {}, turned = () => {}, stays = false }) {
    this.kinds.set(kind, { ring, missed, turned, stays });
  }

  /** Whether somebody still sees to an alarm that rang. */
  get busy() {
    return this.hearing.size > 0;
  }

  /** Throws when it cannot be written down: an alarm a restart forgets is none. */
  set({ id, kind, at, grace = GRACE, data = null, kept = true }) {
    if (!named(id) || !kind || !Number.isFinite(at) || !Number.isFinite(grace) || grace < 0) throw Object.assign(new Error("alarm"), { code: "bad_alarm" });
    const before = this.alarms.get(id);
    this.alarms.set(id, { id, kind, at, grace, data, ...(kept ? {} : { kept }) });
    try {
      // The one before may be in the file.
      if (kept || (before && before.kept !== false)) this.save(writeJson);
    } catch (error) {
      if (before) this.alarms.set(id, before);
      else this.alarms.delete(id);
      throw error;
    }
    this.plan();
  }

  /** Returns whether everything dropped so far is written down. What is not would be back after a restart. */
  drop(id) {
    const alarm = this.alarms.get(id);
    if (this.alarms.delete(id) && alarm.kept !== false) this.owed = true;
    this.settle();
    this.plan();
    return !this.owed;
  }

  settle() {
    if (!this.owed) return;
    try {
      this.save(forgetIn);
    } catch (error) {
      this.log("clock_failed", { error: error.code || error.name });
    }
  }

  get(id) {
    return this.alarms.get(id) || null;
  }

  of(kind) {
    return [...this.alarms.values()].filter((alarm) => alarm.kind === kind).sort((a, b) => a.at - b.at);
  }

  save(write) {
    write(this.file, { zone: this.seen?.zone || this.known, alarms: [...this.alarms.values()].filter(({ kept }) => kept !== false) });
    this.owed = false;
  }

  start() {
    this.running = true;
    // Another time zone than when this was last written down is news as well.
    this.seen = { at: this.now(), zone: this.known || this.zone() };
    this.check();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  /** `least`: not before that many ms, for what could not be done just now. */
  plan(least = 0) {
    clearTimeout(this.timer);
    if (!this.running) return;
    const waiting = [...this.alarms.values()].filter((alarm) => this.kinds.has(alarm.kind) && !this.rung.has(alarm)).map(({ at }) => at - this.now());
    // With nothing to wait for it still has to hear of another time zone.
    this.timer = setTimeout(() => this.check(), Math.max(least, Math.min(this.look, ...waiting), 0));
    this.timer.unref?.();
  }

  check() {
    if (!this.running) return;
    const now = this.now();
    const zone = this.zone();
    const turned = now < this.seen.at - BACK || zone !== this.seen.zone;
    this.seen = { at: now, zone };
    // First, or something would ring at a time that counts no more.
    if (turned) for (const [kind, heard] of this.kinds) this.tell(kind, () => heard.turned());
    this.settle();
    let stuck = false;
    for (const alarm of [...this.alarms.values()].filter((one) => one.at <= now && !this.rung.has(one)).sort((a, b) => a.at - b.at)) {
      const { id, kind, at, grace, data } = alarm;
      const heard = this.kinds.get(kind);
      const late = now - at;
      // The one before may have dropped it or moved it.
      if (this.alarms.get(id) !== alarm || (!heard && late < UNKNOWN_FOR)) continue;
      if (heard?.stays) this.rung.add(alarm);
      else {
        this.alarms.delete(id);
        try {
          if (alarm.kept !== false) this.save(forgetIn);
        } catch (error) {
          // Still in the file, it would ring again after a restart. So it waits, and is missed if this lasts.
          this.alarms.set(id, alarm);
          stuck = true;
          this.log("clock_failed", { error: error.code || error.name });
          continue;
        }
      }
      if (heard) this.tell(kind, () => (late > grace ? heard.missed : heard.ring)({ id, at, late, data }));
    }
    this.plan(stuck ? this.look : 0);
  }

  /** What goes wrong in one of them is no reason for the others not to ring. */
  tell(kind, call) {
    const failed = (error) => this.log("alarm_failed", { kind, error: error?.code || error?.name });
    try {
      const heard = Promise.resolve(call()).catch(failed).finally(() => this.hearing.delete(heard));
      this.hearing.add(heard);
    } catch (error) {
      failed(error);
    }
  }
}
