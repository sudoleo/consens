/**
 * consens' own models as helpers (helpers.mjs). The person names one with @ in
 * a message, and for the answer to that message alone the server runs it, paid
 * by the day's allowance (app/services/connect_helpers.py). Nothing of such a
 * helper runs here: it takes no place among the answers of this computer, and
 * a cut line does not end it.
 */
import { FAILURES } from "./frames.mjs";

const MODEL = /^consens:([^\s]{1,140})$/;
const MOST = 4;
const LABEL_CHARS = 80;
const SAVE_EVERY = 2000;
/** As long as the server keeps what a message allowed, at most (connect_memory.py). */
const ALLOWED = 6 * 60 * 60_000;
/** The server reads messages of up to 1 MiB. */
const TASK_BYTES = 1_000_000;

/** What went wrong at consens is not what the same code means for a plan. */
const REASONS = {
  interrupted: "The work at consens was cut off by a restart.",
  model_unavailable: "This model is not available at consens.",
  // Named it was, or helpers.mjs would have refused it: what the message allowed is used up or over.
  not_allowed: "consens no longer allows this model for this answer.",
};
export const reasonOf = (provider, code) => (provider === "consens" && REASONS[code]) || FAILURES[code] || FAILURES.provider_error;

const words = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, LABEL_CHARS).toWellFormed() : "");

/** The models a message names, as the page sends them. */
export function namedModels(list) {
  return (Array.isArray(list) ? list : []).slice(0, MOST).flatMap((one) => {
    const [modelId, model] = MODEL.exec(one?.model_id) || [];
    return model ? [{ modelId, model, label: words(one.label) || model, family: words(one.family) }] : [];
  });
}

/** Stands in the message, not in the tools: a provider program asks for those once and keeps them over several answers. */
export const namedNote = (named) => (named.length
  ? `\n\n[Named with @, for helpers of this answer: ${named.map(({ modelId, label }) => `${modelId} (${label})`).join(", ")}]` : "");

export class ConsensHelpers {
  constructor(runs, { send = () => false } = {}) {
    Object.assign(this, { runs, send });
    /** Whether the server at the other end knows how. */
    this.able = false;
    /** Those at work, by the id of their chat. */
    this.working = new Map();
    /** Answers that are over, by their request, with the time they ended. */
    this.ended = new Map();
  }

  /** Does the work of the helper's run: it only waits for the server. */
  async drive(run) {
    const { runs } = this;
    const ended = new Promise((resolve) => { run.settle = resolve; });
    const saving = setInterval(() => runs.keep(run), SAVE_EVERY);
    this.working.set(run.chat, run);
    try {
      run.writer.started();
      this.ask(run);
      const said = await Promise.race([ended, run.halted]);
      if (!said || run.over || run.stopping) {
        this.send({ t: "helper_stop", id: run.chat });
        runs.end(run, { k: "failed", code: run.stopping || "interrupted" });
        return;
      }
      if (!said.text?.trim()) {
        runs.end(run, { k: "failed", code: said.code });
        return;
      }
      if (said.sources?.length) run.writer.handle({ k: "tool", id: "web", name: "search", state: "succeeded", sources: said.sources });
      // The server may have taken out words it had passed on already.
      run.writer.restate(said.text);
      run.parent.one.short = said.cut === true;
      runs.end(run, { k: "done" });
    } finally {
      clearInterval(saving);
      this.working.delete(run.chat);
    }
  }

  /** `again`: the server may have it already. It never begins the same helper twice. */
  ask(run) {
    const { question: task } = run.turn;
    if (JSON.stringify(task).length > TASK_BYTES) run.settle({ code: "too_large" });
    else if (this.send({ t: "helper_start", id: run.chat, run: run.parent.run.request, model: run.model, task, ...(run.timezone ? { timezone: run.timezone } : {}), ...(run.asked ? { again: true } : {}) })) run.asked = true;
  }

  /** With every greeting: whoever is at work picks up what was said while the line was cut. */
  linked(able) {
    this.able = able;
    if (!able) {
      for (const run of this.working.values()) run.settle({ code: "interrupted" });
      return;
    }
    this.send({ t: "helpers", ids: [...this.working.keys()] });
    for (const run of this.working.values()) this.ask(run);
    this.forget();
    for (const run of this.ended.keys()) this.send({ t: "helper_over", run });
  }

  heard({ t, id, ...said }) {
    const run = this.working.get(id);
    if (t === "helper_end") {
      this.send({ t: "helper_got", id });
      run?.settle(said);
    } else if (run && !run.over) {
      for (const thought of said.thoughts || []) run.writer.handle({ k: "reasoning", id: thought.id, text: thought.text });
      if (said.whole) run.writer.restate(said.text || "");
      else if (said.text) run.writer.text(said.text);
    }
  }

  /** The answer is over, and with it what the person allowed by naming the models. */
  over(request) {
    this.forget();
    // Told again with every greeting: nobody says whether it arrived on a line that broke.
    this.ended.set(request, Date.now());
    if (this.able) this.send({ t: "helper_over", run: request });
  }

  forget() {
    for (const [request, at] of this.ended) if (Date.now() - at > ALLOWED) this.ended.delete(request);
  }
}
