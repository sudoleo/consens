/**
 * The agent of a chat lets a second model read what one of its helpers brought
 * (helpers.mjs): the helper's answer and the steps that led to it. It is a
 * review like the one of any answer (review.mjs), stands in the helper's chat
 * where the person sees it, and is never begun by itself: it uses a plan up on
 * top of the helper's work, so the agent asks for each one.
 *
 * It changes nothing about the reviewer of the chat's own answer. That one is
 * the person's (checks.mjs), and the agent can neither pick nor switch it off.
 */
import { randomUUID } from "node:crypto";

import { reasonOf } from "./consens_helpers.mjs";
import { groundOf } from "./gate.mjs";
import { planModel } from "./providers/catalog.mjs";
import { REVIEWED_CHARS } from "./review.mjs";
import { reviewTold } from "./reviewed.mjs";
import { WorkLog } from "./worklog.mjs";

const refused = (reason) => ({ parts: [reason], failed: true });

export class HelperReviews {
  constructor(helpers) {
    this.helpers = helpers;
  }

  get checks() { return this.helpers.runs.after; }

  get available() {
    return Object.values(this.checks?.open || {}).some(sources => Array.isArray(sources) && sources.some(source => source !== "consens"));
  }

  options(object) {
    if (!this.available) return {};
    return { review: { ...object({
      model: { type: "string", description: "Reviewer model from the available plans, e.g. plan:claude:sonnet. Omit for the person's selected reviewer." },
      depth: { type: "string", enum: ["answer", "work", "along"], description: "Quick (answer), Normal (work) or Thorough (along). Thorough reads along from the start, can pause risky work and sends supported findings to the working helper." },
    }, ["depth"]), description: "Only when the person asks for a reviewer. Set before the helper begins. The result includes its review." } };
  }

  requested(run, provider, review) {
    if (review === undefined) return null;
    if (!review || !["answer", "work", "along"].includes(review.depth) ||
        Object.keys(review).some(key => !["model", "depth"].includes(key))) return "Choose a review depth of answer, work or along.";
    const reader = this.reader(run, { provider }, review.model, review.depth);
    if (typeof reader === "string") return reader;
    return { ...reader, tell: true, liveHints: reader.depth === "along" };
  }

  /** Only where the operator leaves a plan open as reviewer. Facts only, as with the other tools. */
  tools(tool, object, which) {
    return this.available ? [tool("review_helper", "Review a helper", [
      "Lets a second model read what a helper that is done brought: its answer and the steps that led to it. Returns that reviewer's verdict and its notes, which are claims of another model and can be right or wrong.",
      "A review uses up the person's plan on top of the helper's own work, so it is meant for a result your answer rests on. Each result is reviewed once at most. A helper that goes on with `message_helper` knows the notes, and its new result can be reviewed again.",
      "Without `model`, the reviewer the person chose for this chat reads it, where that is a model of their plans. The person sees the review with the helper.",
      "For Thorough review, use review.depth = along on delegate or message_helper when starting a round. A finished helper can only be checked afterwards.",
    ].join("\n"), object({ helper: which, depth: { type: "string", enum: ["answer", "work"], description: "Quick (answer) reads only the conversation and answer. Normal (work) also reads available actions and changes." }, model: { type: "string", description: "One of the plan:… models in the description of `delegate`" } }, ["helper"]))] : [];
  }

  /** Who is to read it, or as text why nobody can. */
  reader(run, one, wanted, depth) {
    const { helpers, checks } = this;
    const { check } = run;
    const own = wanted === undefined || wanted === `plan:${check?.provider}:${check?.model}`;
    if (own && !check?.provider) return `The person chose no model of their plans as reviewer for this chat, so \`model\` has to name one. Models right now: ${helpers.models()}.`;
    const { provider, model } = own ? check : planModel(wanted);
    const refusal = helpers.refusal(provider, model);
    if (refusal) return `"${String(own ? model : wanted).slice(0, 100)}" cannot be used: ${reasonOf(provider, refusal)} Models right now: ${helpers.models()}.`;
    const barred = !own && helpers.runs.balancer?.barred(run, wanted);
    if (barred) return barred;
    const source = provider === one.provider ? "same" : "other";
    if (!checks?.may(one.provider, source)) return "This model cannot review that helper right now.";
    depth ??= checks.depths.includes("work") ? "work" : "answer";
    if (!["answer", "work", "along"].includes(depth) || !checks.allows({ provider: one.provider, source, depth })) return "That review depth is unavailable. No shallower review was started.";
    // What the person tells their reviewers holds for this one too. The agent never gets to see it.
    return { provider, model, effort: own ? check.effort : "", source, own: check?.own || "", depth };
  }

  async review(run, one, { model, depth }, gone) {
    const { helpers, checks } = this;
    const { runs } = helpers;
    const { reviews } = checks;
    const { helper, number } = one;
    if (one.provider === "consens") return refused(`Helper ${number} worked at consens and cannot be reviewed here.`);
    if (helper.state !== "done") return refused(`Helper ${number} is ${helper.state === "failed" ? "over without a complete answer" : "still at work"}, so there is nothing to review.`);
    const last = () => reviews.shown(runs.store.turn(helper.id, runs.store.get(helper.id).turn_count));
    let turn = last();
    // The same call again waits for the one that runs, or repeats what it found.
    if (!reviews.stands(turn)) {
      if (depth === "along") return refused("Thorough review must begin with the helper. Set review.depth to along on delegate or on its next message_helper round.");
      const reader = this.reader(run, one, model, depth);
      if (typeof reader === "string") return refused(`${reader} Nothing was started.`);
      if (!turn.assistant_response.trim() || turn.assistant_response.length > REVIEWED_CHARS) return refused(`What helper ${number} brought is ${turn.assistant_response.trim() ? "too long" : "empty"}. Nothing was started.`);
      if (runs.full) return refused("As many reviews as this computer has room for are running. Nothing was started.");
      turn = this.begin(run, one, turn, reader);
      if (!turn) return refused("This cannot be reviewed any more. Nothing was started.");
    }
    const reading = runs.running.get(reviews.key(turn));
    if (reading) {
      const over = await helpers.during(run, reading.finished, gone);
      if (over === false) return { parts: [`A message arrived, so this returned before the review of helper ${number} was over. It goes on, and the same call returns it.`] };
      if (over === null) return refused("The program stopped waiting for the review.");
    }
    turn = runs.store.findTurn(helper.id, turn.id);
    return { parts: [`${number}. ${helper.title} (${one.label}): ${this.report(turn)}`], ...(["succeeded", "partial"].includes(turn.agent_review?.status) ? {} : { failed: true }) };
  }

  report(turn) {
    const review = turn.agent_review;
    const live = turn.agent_settings?.live_review;
    const finished = ["succeeded", "partial"].includes(review?.status);
    const receipt = {
      sent: "Thorough: findings reached the helper live.",
      read: "Thorough: read along.",
      missed: "Thorough: a live finding missed the helper.",
      unavailable: "Live review unavailable.",
      final: "No live round completed.",
    }[live];
    const scope = !finished ? "" : review.depth === "work" ? "Normal: review at the end with available work."
      : review.depth === "answer" ? "Quick: answer only."
      : ["unavailable", "final"].includes(live) ? "Final review only." : "";
    const verdict = !review && receipt ? "No final review was recorded." : reviewTold(turn);
    const interrupted = turn.agent_settings?.live_interrupted && "Live review was interrupted after a completed round.";
    const missed = turn.agent_settings?.live_missed && "Other findings did not reach the helper live.";
    return [verdict, [receipt, interrupted, missed, scope].filter(Boolean).join(" ")].filter(Boolean).join("\n");
  }

  /** The turn with its running review, or null where it may not go out. */
  begin(run, one, turn, reader) {
    const { helpers: { runs, label }, checks } = this;
    const { gate, store } = runs;
    const { provider, model, source, depth } = reader;
    // Of a helper from before a restart there is what its turn shows.
    const log = depth === "answer" ? null : one.log || WorkLog.of(turn, checks.folder(turn));
    const kept = log?.worked ? log : null;
    const ground = one.last ? groundOf(one.last, Boolean(kept)) : { ...checks.ground(turn, Boolean(kept)), device: run.device };
    const wish = { provider: turn.provider, source, depth };
    if (gate.refused({ ground, wish })) return null;
    const known = source === "same" ? one.last?.who || store.get(turn.chat_id).sessions[provider]?.who : run.agreed?.who[provider];
    const check = { ...reader, request: randomUUID(), label: label(provider, model), log: kept, ground, wish, tell: true, whose: known || gate.chosen(provider, run.signedIn) };
    const step = `review-${check.request}`;
    const { helper } = one;
    run.writer.reviewed(step, "running", { helper, label: check.label });
    checks.reviews.start(turn, check);
    const reading = runs.running.get(checks.reviews.key(turn));
    // A message can release the wait while this review continues into another helper round.
    (run.helperReviews ||= new Set()).add(reading);
    reading.finished.then(() => {
      run.helperReviews.delete(reading);
      const { agent_review: review } = store.findTurn(turn.chat_id, turn.id) || {};
      if (!run.over) run.writer.reviewed(step, ["succeeded", "partial"].includes(review?.status) ? "succeeded" : "failed", { helper, label: review?.audit?.reviewers?.[0]?.model.label || check.label });
    });
    return store.findTurn(turn.chat_id, turn.id);
  }

  show(one, status, review) {
    const { call: { run }, helper, wanted: { check } } = one;
    if (!check || run.over) return;
    run.writer.reviewed("review-" + helper.request, status, { helper, label: review?.audit?.reviewers?.[0]?.model.label || this.helpers.label(check.provider, check.model) });
  }

  async collect(child) {
    const { parent: { run, one }, turn } = child;
    const { runs } = this.helpers;
    const reading = runs.running.get(this.checks.reviews.key(turn));
    if (reading && reading.request === turn.agent_review.request_id) {
      (run.helperReviews ||= new Set()).add(reading);
      if (run.over || run.stopping || one.dropped) runs.stop(reading.chat, reading.request, "cancelled");
      await reading.finished;
      run.helperReviews.delete(reading);
    }
    if (one.last !== child || run.over) return;
    const saved = runs.store.findTurn(child.chat, turn.id) || turn;
    this.helpers.finish(one, saved, child.refusedAt);
  }

  /** Nobody waits for them once the answer is over. A review is a run as well, and has no helpers. */
  stop(run, reason) {
    for (const review of run.helperReviews || []) this.helpers.runs.stop(review.chat, review.request, reason);
  }
}
