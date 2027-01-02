/**
 * One reviewer that reads along while an answer is worked on, in a single
 * session of its own that can touch nothing. When it gets a round stands in
 * rounds.mjs. The work never waits for it: a round that fails, hangs or is no
 * longer affordable costs that round, never the answer. It can request a pause (`halt`) or pass
 * marks to `found`. Only along.mjs decides which claims the agent may hear.
 */
import { Rounds, readRound } from "./rounds.mjs";

const LOOK = 10_000;
/** One round, searches included. */
const ROUND_LIMIT = 3 * 60_000;
const FAILURES_ALLOWED = 2;
const KEPT_MARKS = 60;

export class Watch {
  /**
   * `open()` resolves to a reviewer's session, `first()` is what it reads before
   * the work itself, `may()` resolves to whether another round is affordable
   * now: the plan's rest and the memory. `heard(event)` gets what the session
   * reports, `found(marks)` what a round marked, and
   * `halt({kind, entry, reason, quote})` stops the work.
   */
  constructor({ log, open, first, may, halt, reviewReads = false, found = () => {}, asks = () => ({}), clock = Date.now, look = LOOK, limit = ROUND_LIMIT }) {
    Object.assign(this, { log, open, first, may, halt, found, asks, clock, limit });
    this.rounds = new Rounds({ now: clock(), reviewReads });
    this.session = null;
    this.busy = null;
    this.failures = 0;
    this.marks = [];
    /** The check at the end, once it has asked for the last word (review.mjs). */
    this.last = null;
    /** Why no further round comes: "" while it reads along. */
    this.stopped = "";
    this.timer = setInterval(() => this.look(), look);
    this.timer.unref();
  }

  add(event) {
    this.log.add(event);
    this.look();
  }

  /** While the work waits for the person, nothing new happens and nobody is asked. */
  rest(resting) {
    this.resting = resting;
  }

  look() {
    if (this.busy || this.stopped || this.resting || !this.rounds.due(this.log, this.clock())) return;
    this.busy = this.round().catch(() => this.failed("provider_error")).finally(() => { this.busy = null; });
  }

  async round() {
    // Looked at each time: another program may need the memory by now. That can take, and a Stop does not wait for it.
    if (!await Promise.race([this.may(), this.closing()])) {
      this.stop("no_room");
      return;
    }
    if (this.session && !this.session.alive) this.log.retell();
    const entries = this.log.take();
    // Counted before it is known how it goes: a round that fails has been paid as well.
    this.rounds.took(entries, this.clock());
    const result = await this.ask({ work: entries });
    if (this.stopped) return;
    if (result.k !== "done") {
      this.failed(result.code);
      return;
    }
    const read = readRound(result.text, this.log);
    if (!read) {
      this.failed("review_unreadable");
      return;
    }
    this.failures = 0;
    this.marks = [...this.marks, ...read.marks].slice(-KEPT_MARKS);
    this.found(read.marks);
    if (read.halt) this.halt(read.halt, result.model);
  }

  /** `limit` of its own, as a hanging program must not hold the next round for ever. */
  async ask(material, limit = this.limit) {
    const { heard = () => {}, begin, ended = () => {} } = this.asks();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ k: "failed", code: "late" }), limit); });
    try {
      const fresh = !this.session?.alive;
      if (fresh) {
        // It died in between: whoever begins now has heard nothing, and its folder has to go.
        this.drop();
        const opening = this.open();
        const session = await Promise.race([opening, late, this.closing()]);
        if (!session || session.k) {
          opening.then((found) => found.close(), () => {});
          return session || { k: "failed", code: "cancelled" };
        }
        this.session = session;
      }
      const { session } = this;
      const text = JSON.stringify({ ...(fresh ? { ...this.first(), ...(this.marks.length ? { your_earlier_marks: this.marks } : {}) } : {}), ...material });
      const result = await Promise.race([session.ask(text, heard, { begin: async () => await begin?.() || (this.session === session ? null : { k: "failed", code: "cancelled" }) }), late, this.closing()]) || { k: "failed", code: "cancelled" };
      ended(result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  closing() {
    this.closed ||= new Promise((resolve) => { this.end = resolve; });
    return this.closed;
  }

  failed(code) {
    this.failures += 1;
    this.drop();
    this.log.retell();
    // A plan that is used up is not asked again in the same answer.
    if (code === "limit_reached" || this.failures >= FAILURES_ALLOWED) this.stop(code);
  }

  drop() {
    this.session?.close();
    this.session = null;
  }

  /** No further round. What was found stays. */
  stop(why) {
    this.stopped ||= why || "over";
    clearInterval(this.timer);
    this.drop();
  }

  /**
   * The answer stands. Resolves to the reviewer's last word on it in the same
   * session, which has read the work already, or to null when that session is
   * gone, breaks or never began: then the answer is checked like any other.
   */
  async finish(material, limit) {
    clearInterval(this.timer);
    await this.busy;
    if (this.stopped || !this.session?.alive) {
      this.drop();
      return null;
    }
    this.stopped = "over";
    const result = await this.ask({ ...material, work: this.log.take(), answer_is_final: true }, limit);
    this.drop();
    return result.code === "provider_error" ? null : result;
  }

  /** The person stopped the answer or it failed. */
  close() {
    this.stop("over");
    this.closing();
    this.end(null);
  }
}
