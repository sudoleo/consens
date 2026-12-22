/**
 * The reviewer a person chose for the answers of their plans: once an answer
 * stands, its check begins here by itself, also with no page open. It never
 * holds an answer up, is never made up for later and never runs twice. What a
 * check is stands in review.mjs, what follows it in mend.mjs.
 */
import { randomUUID } from "node:crypto";

import { alongside } from "./along.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { roomForSecond } from "./resources.mjs";
import { REVIEWED_CHARS } from "./review.mjs";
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

  /** A new message: it never waits for the mending of the answer before it. */
  begun(chat) {
    this.reviews.mender.forget(chat);
    for (const run of this.runs.of(chat)) if (run.mending) this.runs.stop(chat, run.request, "newer_message");
  }

  /** What the provider program of an answer reports. The work is written down only where somebody is to read it. */
  heard(run, event) {
    const { check } = run;
    if (!["work", "along"].includes(check?.depth)) return;
    run.log ||= new WorkLog({ folder: run.folder });
    if (check.depth === "along") {
      const { runs, reviews, providers, room } = this;
      run.watch ||= alongside(run, { runs, reviews, providers, room, hindered: (one) => this.hindered(one), allowed: () => this.may(run.provider, check.source) && this.depths.includes("along") });
      run.watch.add(event);
    } else run.log.add(event);
  }

  /** Right before the reviewer of an answer is asked: how that ends without asking, or null. */
  hindered({ check, provider, place, device }) {
    const { runs, providers } = this;
    if (providers.usedUp(check.provider)) return { k: "failed", code: "limit_reached", resets_at: Math.ceil(providers.freeAt[check.provider] / 1000) };
    return runs.shut || !this.may(provider, check.source) || !runs.access.still({ ...place, device }) ? { k: "failed", code: "interrupted" } : null;
  }

  /** The answer is about to be saved as finished: its review goes with it, so every page knows of it at once. */
  concluding({ check }, turn) {
    if (!check?.provider || !this.may(turn.provider, check.source)) return;
    const { providers, runs } = this;
    const text = turn.assistant_response;
    if (!text.trim() || text.length > REVIEWED_CHARS || runs.full || providers.usedUp(check.provider) || providers.refusal(check.provider, check.model)) return;
    turn.agent_review = this.reviews.running({ ...check, request: randomUUID(), label: providers.label(check.provider, check.model) }, turn);
  }

  ended(run) {
    const { turn, check, log, watch } = run;
    const { status, agent_review: review } = turn;
    if (status === "completed") this.reviews.mender.answered(run);
    if (status === "completed" && review?.status === "running") this.reviews.launch({ ...turn }, { ...check, request: review.request_id, log: log?.worked ? log : null, watch, hindered: () => this.hindered(run) });
    else watch?.close();
    run.log = null;
    run.watch = null;
  }
}
