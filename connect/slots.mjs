/**
 * How many answers may run at once. The computer decides, not the page: a
 * provider program at work takes 250 to 500 MB, and too many of them would
 * slow down what the person is doing. A provider that says it is overloaded
 * gets fewer at a time until it recovers. While the computer struggles
 * (strain.mjs) nothing is added to what works already; nothing of that is slowed.
 * Where the person wants the computer spared (easy.mjs), two at a time are enough.
 */
import os from "node:os";

import { freeMemory, pluggedIn } from "./resources.mjs";

const GB = 1024 ** 3;
const MOST = 8;
/** Always possible, whatever the memory says: macOS makes room for them. */
export const FIRST = 2;
const EACH = 0.6 * GB;
/** Stays free for the person's own programs. */
const KEEP = 2 * GB;
const FRESH = 5000;
const EASE = 2 * 60_000;
/** On a computer that struggles but holds, so long after a beginning the next one: by then the first can be seen in its memory. */
const SETTLES = 20_000;
/** While there is nothing that looks after the computer. */
const EASY = { level: 0, calm: true };

export class Slots {
  constructor({ total = os.totalmem(), free = freeMemory, mains = pluggedIn, now = Date.now, ease = EASE } = {}) {
    Object.assign(this, { free, mains, now, ease });
    this.most = Math.min(MOST, Math.max(FIRST, Math.floor(total / (4 * GB))));
    this.known = { at: 0, free: 0, mains: false };
    /** Started since the memory was last looked at, so not yet to be seen in it. */
    this.fresh = 0;
    this.eased = {};
    this.strain = EASY;
    /** Whether the person wants the computer spared. */
    this.easy = false;
    this.last = 0;
  }

  get stale() {
    return this.now() - this.known.at > FRESH;
  }

  /** Looks at the computer. Never fails: what cannot be read counts as little. */
  look() {
    this.looking ||= Promise.all([this.free().catch(() => 0), this.mains().catch(() => false)]).then(([free, mains]) => {
      this.known = { at: this.now(), free, mains };
      this.fresh = 0;
    }).finally(() => { this.looking = null; });
    return this.looking;
  }

  /**
   * How many this computer takes besides those `running`, as last seen.
   * `waiting` ones have handed their work to others and take no place, only the
   * memory they hold. Where nobody but them is left there is always room for
   * one, or they would wait for each other for ever.
   */
  left(running, waiting = 0) {
    // Whoever is alone never waits for memory: there is nobody whose end would bring any.
    if (this.strain.level) return running ? Math.min(this.holds ? 1 : 0, this.usual(running, waiting)) : 1;
    return this.usual(running, waiting);
  }

  usual(running, waiting) {
    if (running + waiting < FIRST) return FIRST - running - waiting;
    const room = this.stale ? 0 : Math.max(0, Math.min(this.allowed - running, this.room));
    return running ? room : Math.max(1, room);
  }

  /** A struggling computer that gets no worse takes one more at a time: macOS can stand at its warning for hours. */
  get holds() { return this.strain.level === 1 && this.strain.calm && this.now() - this.last >= SETTLES; }

  get allowed() {
    return this.easy ? Math.min(FIRST, this.usually) : this.usually;
  }

  get usually() {
    return this.known.mains ? this.most : Math.max(FIRST, Math.floor(this.most / 2));
  }

  get room() {
    return Math.floor((this.known.free - KEEP) / EACH) - this.fresh;
  }

  /** Only memory is missing for one more besides those `running` and `waiting`. */
  tight(running, waiting = 0) {
    if (this.strain.level && running) return !this.left(running, waiting) && running < this.allowed;
    return !this.stale && running + waiting >= FIRST && running < this.allowed && this.room < 1;
  }

  /**
   * What one more waits for besides those `running` and `waiting`: "easy" where
   * it would begin at once if the person had not asked to spare the computer,
   * "memory", or "" for a place like any other.
   */
  reason(running, waiting = 0) {
    const { easy } = this;
    this.easy = false;
    try {
      if (easy && running >= FIRST && this.left(running, waiting) > 0) return "easy";
      return this.tight(running, waiting) ? "memory" : "";
    } finally {
      this.easy = easy;
    }
  }

  /** Whether `provider` takes one more besides its `running` ones. */
  takes(provider, running) {
    const eased = this.eased[provider];
    if (!eased) return true;
    if (this.now() >= eased.until) {
      delete this.eased[provider];
      return true;
    }
    return running < eased.most;
  }

  started() {
    this.fresh += 1;
    this.last = this.now();
  }

  /** `running` counts this provider's answers, the one that just ended included. */
  ended(provider, code, running) {
    if (code === "provider_busy") this.eased[provider] = { most: Math.max(1, Math.floor(running / 2)), until: this.now() + this.ease };
    else if (!code && this.eased[provider]) this.eased[provider].most += 1;
  }
}
