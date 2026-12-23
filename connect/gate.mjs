/**
 * The one question right before something of an answer goes to a provider: for
 * a check (review.mjs), a round and the last word of a reviewer that reads
 * along (along.mjs), the mending (mend.mjs) and an answer that goes on after a
 * halt (runs.mjs). A program can take long to open, and meanwhile the person
 * may have stopped it, lowered a right, put another folder there or signed in
 * as somebody else. So it is asked in `begin`, as the last thing before the
 * words go out, and once more, without the account, before what came back
 * replaces an answer: by then the right one has made it and paid for it.
 */
import { identityOf } from "./identity.mjs";
import { UNKNOWN } from "./providers/index.mjs";

const no = (code, more = {}) => ({ k: "failed", code, ...more });

/**
 * Where an answer was made and by which rights: whatever follows it holds to
 * that. The folder counts as soon as something of it is involved: `work` is
 * the log of what was done there.
 */
export const groundOf = ({ chat, place, device, at, folder, lies }, work = false) => ({ chat, place, device, at, folder: work || place.path ? folder : "", lies });

/** The same for something that begins only now, with `folder` as the one its log tells of. */
export function groundNow({ chat, place, device = "", folder = "" }) {
  const at = place.path ? identityOf(place.path) : "";
  const there = folder || (at ? place.path : "");
  return { chat, place, device, at, folder: there, lies: there ? identityOf(there) : "" };
}

export class Gate {
  /** `allows(wish)`: whether the operator still leaves this kind of automatic check open. */
  constructor({ runs, providers, allows }) {
    Object.assign(this, { runs, providers, allows });
  }

  /** Whose plan it is right now. Kept as `who` when something begins. */
  account(provider) {
    return this.providers.account(provider);
  }

  /** The same after a look, where something may have changed: for what begins or goes out next. */
  async settled(provider) {
    await this.providers.fresh(provider);
    return this.account(provider);
  }

  /** Who was signed in when that could last be said: what is known of the plan is about them. */
  confirmed(provider) {
    return this.providers.who[provider] || "";
  }

  /** Whom a check was asked of, by what was known `then` (`providers.now`): it keeps to that account until it is over. */
  chosen(provider, then) {
    return this.providers.chosen(provider, then);
  }

  /** `begin` of a request by `run`, whose plan can be used up meanwhile (`spent`). `given()` is what holds after the look. */
  async last(run, given) {
    await this.settled(run.provider);
    run.spent ||= this.refused({ to: run.provider, ...given() });
    return run.spent;
  }

  /**
   * How it ends without being asked, or null. `to` and `who` are the plan and
   * its account, and are missing where consens is asked or nobody any more. `run` is what is asked for,
   * `main` the answer a reviewer reads along with. `who` is missing only for the
   * person's own question: that one may be tried on a plan that looks used up,
   * because only the provider knows. `soon` where `last` comes after it: that
   * looks once more before it gives up because nobody can say who it is.
   */
  refused({ to, run, main, ground, who, wish }, { soon = false } = {}) {
    const { runs, providers } = this;
    const stopped = main?.stopping || run?.stopping;
    if (stopped) return no(stopped);
    if (runs.shut || run?.over) return no("interrupted");
    const lost = runs.lost(ground);
    if (lost) return no(lost);
    if (wish && !this.allows(wish)) return no("interrupted");
    if (who === undefined) return null;
    // A look that failed says nothing about the plan.
    const unready = providers.states[to].state === "error" ? null : providers.unready(to);
    if (unready) return no(unready);
    const now = this.account(to);
    if (!(soon && now === UNKNOWN) && (who !== now || who === UNKNOWN)) return no("interrupted");
    const until = providers.spentUntil(to);
    return until ? no("limit_reached", { resets_at: Math.ceil(until / 1000) }) : null;
  }
}
