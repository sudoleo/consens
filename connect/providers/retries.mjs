/**
 * The provider's service does not answer, and its program asks again by itself,
 * or waits without a word. The person hears of it as soon as it takes longer
 * than a hiccup, and after a while the answer ends where it can go on later.
 */
const SHOWN_AFTER = 45_000;
const GIVEN_UP_AFTER = 600_000;
/** The first time, this short a pause is over before anybody has read of it. */
const HICCUP = 2000;

export class Retries {
  constructor({ emit, giveUp = () => {}, shownAfter = SHOWN_AFTER, givenUpAfter = GIVEN_UP_AFTER }) {
    Object.assign(this, { emit, giveUp, shownAfter, givenUpAfter });
    this.shown = false;
  }

  /** A request went out. */
  asked() {
    if (this.end) return;
    this.wait();
    this.quiet = setTimeout(() => this.show(), this.shownAfter);
    this.quiet.unref();
  }

  /** The program says that it asks again, for the `attempt`th time after `pause`. */
  again({ attempt = 1, pause = 0 }) {
    this.wait();
    if (attempt > 1 || pause >= HICCUP) this.show();
  }

  wait() {
    this.end ||= setTimeout(() => this.giveUp(), this.givenUpAfter);
    this.end.unref();
  }

  show() {
    if (this.shown) return;
    this.shown = true;
    this.emit({ k: "retry", state: "waiting" });
  }

  /** The service answers, or the answer is over. */
  over() {
    if (!this.end) return;
    clearTimeout(this.end);
    clearTimeout(this.quiet);
    this.end = null;
    if (this.shown) this.emit({ k: "retry", state: "over" });
    this.shown = false;
  }
}
