/**
 * The reviewer a person chose for the answers of their plans: once an answer
 * stands, its check begins here by itself, also with no page open. It never
 * holds an answer up, is never made up for later and never runs twice. What a
 * check is stands in review.mjs, what follows it in mend.mjs.
 */
import { randomUUID } from "node:crypto";

import { alongside } from "./along.mjs";
import { groundNow, groundOf } from "./gate.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { roomForSecond } from "./resources.mjs";
import { REVIEWED_CHARS } from "./review.mjs";
import { undecided } from "./several.mjs";
import { WorkLog } from "./worklog.mjs";

const SOURCES = ["other", "same", "consens"];
/** How far a plan looks: at the answer, also at the work that led to it (worklog.mjs), or along with it (watch.mjs). */
const DEPTHS = ["answer", "work", "along"];
const OWN_WORDS = 1000;

/** The person's own words to their reviewers, as consens takes them (user_settings.reviewer_instructions). */
export const ownWords = (value) => {
  const text = typeof value === "string" ? value.trim().toWellFormed() : "";
  return text && Array.from(text).length <= OWN_WORDS ? text : "";
};

export class Checks {
  constructor({ runs, reviews, providers, room = roomForSecond }) {
    Object.assign(this, { runs, reviews, providers, room });
    /** Which sources may check by themselves, per answering provider, as the server last said. */
    this.open = {};
    this.depths = [];
  }

  welcome(checks, depths) {
    this.open = checks && typeof checks === "object" ? checks : {};
    this.depths = Array.isArray(depths) ? depths : [];
  }

  /** The `check` of a message, or null: a wish that does not fit never keeps the answer from coming. */
  read(given, provider) {
    const { source, model_id: id, reasoning_effort: effort = "default", depth } = given && typeof given === "object" ? given : {};
    if (!SOURCES.includes(source) || !this.may(provider, source)) return null;
    const more = { source, mend: given.findings_to_agent === true, own: ownWords(given.reviewer_instructions) };
    if (source === "consens") return more;
    const [, reader, model] = /^plan:(claude|chatgpt):(.+)$/.exec(id || "") || [];
    if (!reader || (reader === provider) !== (source === "same") || !validModel(model) || !(effort === "default" || validEffort(effort))) return null;
    return { ...more, provider: reader, model, effort: effort === "default" ? "" : effort, depth: DEPTHS.includes(depth) && this.depths.includes(depth) ? depth : "answer" };
  }

  may(provider, source) {
    return Array.isArray(this.open[provider]) && this.open[provider].includes(source);
  }

  /** The same for a check that has been wished for: `depth` can be closed on its own. */
  allows({ provider, source, depth }) {
    return this.may(provider, source) && (depth === "answer" || this.depths.includes(depth));
  }

  /** A new message: it never waits for the mending of the answer before it. */
  begun(chat) {
    this.reviews.mender.forget(chat);
    for (const run of this.runs.of(chat)) if (run.mending) this.runs.stop(chat, run.request, "newer_message");
  }

  /**
   * What the provider program of an answer reports. The work is written down
   * only where somebody is to read it. A helper has no check of its own: what
   * it does is part of the work of the answer it helps.
   */
  heard(run, event) {
    if (!run.parent) this.note(run, event);
    else if (!run.parent.one.own && ["tool", "wrote"].includes(event.k)) this.note(run.parent.run, { ...event, helper: run.parent.one.number });
  }

  /** A helper began or is over: what it was told, and what came back from it. */
  helped(run, { number, helper: { title }, label, wanted: { task }, text, reason }) {
    this.note(run, { k: "helper", helper: number, title, label, ...(text ? { text } : reason ? { reason } : { task }) });
  }

  note(run, event) {
    const { check } = run;
    if (run.over || !["work", "along"].includes(check?.depth)) return;
    run.log ||= new WorkLog({ folder: run.folder });
    if (check.depth === "along") {
      if (!run.watch) {
        const { runs, reviews, providers, room } = this;
        const watch = alongside(run, { runs, reviews, providers, room, wish: this.wish(run) });
        run.watch = watch;
        // A round that is still being prepared must not go out after the Stop.
        run.halted.then(() => watch.close());
      }
      run.watch.add(event);
    } else run.log.add(event);
  }

  wish({ provider, check: { source, depth } }) {
    return { provider, source, depth };
  }

  /** The answer is about to be saved as finished: its review goes with it, so every page knows of it at once. */
  concluding({ check }, turn) {
    if (this.fits(turn, check)) turn.agent_review = this.reviews.running(this.wanted(check), turn);
  }

  fits(turn, check) {
    const { providers, runs } = this;
    const text = turn.assistant_response;
    return Boolean(check?.provider) && this.may(turn.provider, check.source) && !undecided(turn) && Boolean(text.trim()) && text.length <= REVIEWED_CHARS
      && !runs.full && !providers.usedUp(check.provider) && !providers.refusal(check.provider, check.model);
  }

  wanted(check) {
    return { ...check, request: randomUUID(), label: this.providers.label(check.provider, check.model) };
  }

  /**
   * The person took one of several answers (several.mjs), and only that one is
   * checked. Whoever wrote it is over by then, so of its work the reviewer gets
   * what the turn shows of it. `wishes`: the `check` for each plan.
   */
  picked(turn, answer, wishes, { place, device }) {
    this.reviews.mender.picked(turn, answer);
    const check = this.read(wishes?.[turn.provider], turn.provider);
    if (!this.fits(turn, check) || turn.agent_review) return;
    const { store, gate } = this.runs;
    const wrote = store.get(answer);
    const { folder } = wrote?.copy ? wrote : store.get(turn.chat_id);
    const log = check.depth === "answer" ? null : WorkLog.of(turn, folder || "");
    const kept = log?.worked ? log : null;
    // What was done with more than the chat has by now is nobody's to pass on.
    const { access } = turn.agent_settings.project || place;
    const ground = groundNow({ chat: turn.chat_id, place: { ...place, access }, device, folder: kept && !place.path ? folder : "" });
    const wish = this.wish({ provider: turn.provider, check });
    if (gate.refused({ to: check.provider, ground, who: gate.account(check.provider), wish })) return;
    this.reviews.start(turn, { ...this.wanted(check), log: kept, ground, wish });
  }

  ended(run) {
    const { turn, check, log, watch } = run;
    const { status, agent_review: review } = turn;
    if (status === "completed" && !run.several) this.reviews.mender.answered(run);
    if (status === "completed" && review?.status === "running") {
      const kept = log?.worked ? log : null;
      this.reviews.launch({ ...turn }, { ...check, request: review.request_id, log: kept, watch, ground: groundOf(run, Boolean(kept)), who: watch?.who, wish: this.wish(run) });
    } else watch?.close();
    run.log = null;
    run.watch = null;
  }
}
