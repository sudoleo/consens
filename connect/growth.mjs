/**
 * Nobody but the person ever deletes a backup (recovery.mjs), so they have to
 * hear in time that these grow: long before the disk is full, and then not
 * again until much more has come. What they put away is kept here and holds
 * for every page.
 */
import path from "node:path";

import { notesDir } from "./backups.mjs";
import { readJson, writeJson } from "./paths.mjs";
import { look } from "./recovery.mjs";

const GB = 1024 ** 3;
/** From here on it is worth a word, and after one that was put away with as much again. */
export const MUCH = 10 * GB;
const FIRST = 2 * 60_000;
const USUAL = 60 * 60_000;
/** While the word stands, somebody may be clearing up right now. */
const SHOWN = 5 * 60_000;

export class Growth {
  /** `copies()`: asked only once there is something to measure, for they are made with the first use. `tell({bytes} | null)`: what the pages show from now on. */
  constructor({ copies, tell, log = () => {}, times = {} }) {
    Object.assign(this, { copies, tell, log });
    this.times = { first: FIRST, usual: USUAL, shown: SHOWN, ...times };
    this.shown = null;
    this.timer = null;
  }

  get file() { return path.join(notesDir(this.copies().recovery()), "said.json"); }

  start() { this.again(this.times.first); }
  stop() { clearTimeout(this.timer); this.stopped = true; }

  again(wait) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => this.measure(), wait);
    this.timer.unref();
  }

  async measure() {
    try { this.took(await look(this.copies())); }
    catch (error) { this.log("backups_measure_failed", { error: error.code || error.name }); }
    this.again(this.shown ? this.times.shown : this.times.usual);
  }

  /** What a look found, also one the person asked for. */
  took({ bytes, tight, partial }) {
    let said = readJson(this.file, null, { damaged: null })?.bytes ?? null;
    // Cleared up since: what comes then counts from there. A look that did not see all of it says nothing about that.
    if (said !== null && bytes < said && !partial) writeJson(this.file, { bytes: said = bytes });
    const shown = (bytes >= MUCH || tight) && (said === null || bytes >= said + MUCH) ? { bytes } : null;
    if (JSON.stringify(shown) === JSON.stringify(this.shown)) return;
    this.shown = shown;
    this.tell(shown);
  }

  /** The person has read it. */
  putAway() {
    if (!this.shown) return;
    writeJson(this.file, this.shown);
    this.shown = null;
    this.tell(null);
  }
}
