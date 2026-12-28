/**
 * consens' own models as helpers (helpers.mjs). The person names one with @ in
 * a message, and for the answer to that message alone the server runs it, paid
 * by the day's allowance (app/services/connect_helpers.py). Nothing of such a
 * helper runs here: it takes no place among the answers of this computer, and
 * a cut line does not end it.
 */
import { CLOUD } from "./cloud.mjs";
import { FAILURES } from "./frames.mjs";
import { readJson } from "./paths.mjs";

const ENDS = "helper-ends.json";
// Match connect_paths.REQUEST: one malformed replay closes the line.
const REQUEST = /^[A-Za-z0-9](?:[A-Za-z0-9_:-]|\.(?!\.)){0,127}$/;
const MODEL = /^consens:([^\s]{1,140})$/;
const MOST = 4;
const LABEL_CHARS = 80;
/** What a step of the cloud computer says of itself (connect_cloud.py SHOWN). */
const STEP_FIELDS = ["path", "command", "action", "target", "title", "url", "host", "domain"];
const STEP_CHARS = 400;
const SAVE_EVERY = 2000;
/** As long as the server keeps what a message allowed, at most (connect_cloud.py). */
const ALLOWED = 12 * 60 * 60_000;
/** The server reads messages of up to 1 MiB. */
const TASK_BYTES = 1_000_000;

/** What went wrong at consens is not what the same code means for a plan. */
const REASONS = {
  interrupted: "The work at consens was cut off by a restart.",
  model_unavailable: "This model is not available at consens.",
  // Named it was, or helpers.mjs would have refused it: what the message allowed is used up or over.
  not_allowed: "consens no longer allows this for this answer.",
  hold_timeout: "It asked the person for something, and nobody answered.",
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

const step = ({ id, name, status, ...given }) => ({
  id: String(id).slice(0, 120), name, status: ["succeeded", "failed"].includes(status) ? status : "running",
  ...Object.fromEntries(STEP_FIELDS.filter((field) => typeof given[field] === "string").map((field) => [field, given[field].slice(0, STEP_CHARS)])),
});

export class ConsensHelpers {
  constructor(runs, { send = () => false } = {}) {
    Object.assign(this, { runs, send });
    /** Whether the server at the other end knows how. */
    this.able = false;
    /** Brings the files of an order for the cloud computer (cloud.mjs). */
    this.cloud = null;
    /** Those at work, by the id of their chat. */
    this.working = new Map();
    // A restart while offline must not lose the withdrawal of a message's permissions.
    this.file = runs.store.path(ENDS);
    const saved = readJson(this.file, null, { damaged: null });
    const pending = saved?.device === runs.access.device ? saved?.pending : null;
    this.ended = new Map(Object.entries(pending || {}).filter(([id, end]) => REQUEST.test(id) && Number.isFinite(end?.at)));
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
      if (said?.files?.length && run.model === CLOUD) {
        run.parent.one.brought = await this.cloud.take(run, said.files);
        // Not before: with this word consens deletes them.
        this.send({ t: "helper_got", id: run.chat });
      }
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
    const main = run.parent.run;
    if (run.over || run.stopping || main.over || main.stopping) return;
    // Even a replay may reach the server for the first time. Several reconnects need just one replay.
    if (main.paused) {
      if (run.deferred) return;
      run.deferred = true;
      main.paused.until.then((said) => {
        run.deferred = false;
        if (said) this.ask(run);
      });
      return;
    }
    const { question: task } = run.turn;
    if (JSON.stringify(task).length > TASK_BYTES) run.settle({ code: "too_large" });
    else if (this.send({ t: "helper_start", id: run.chat, run: main.request, model: run.model, task, ...(run.timezone ? { timezone: run.timezone } : {}), ...(run.asked ? { again: true } : {}) })) run.asked = true;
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
    if (this.forget()) this.save();
    for (const run of this.ended.keys()) this.send({ t: "helper_over", run, confirm: true });
  }

  heard({ t, id, ...said }) {
    if (t === "helper_closed") {
      if (this.ended.delete(said.run)) this.save();
      return;
    }
    const run = this.working.get(id);
    if (run?.model === CLOUD && words(said.on)) this.runs.helpers.runsOn(run, words(said.on));
    if (t === "helper_end") {
      if (!run || run.model !== CLOUD || !said.files?.length) this.send({ t: "helper_got", id });
      run?.settle(said);
    } else if (run && !run.over) {
      if (said.waiting !== undefined) this.waits(run, said.waiting && (said.question || said.waiting));
      if (run.model === CLOUD) for (const one of Array.isArray(said.steps) ? said.steps : []) if (/^[a-z_]{1,40}$/.test(one?.name)) run.writer.elsewhere(step(one));
      for (const thought of said.thoughts || []) run.writer.handle({ k: "reasoning", id: thought.id, text: thought.text });
      if (said.whole) run.writer.restate(said.text || "");
      else if (said.text) run.writer.text(said.text);
    }
  }

  /** It needs the person, or no longer does (`null`). What it asks stands only at consens, where the page answers it. */
  waits(run, waiting) {
    run.asks = waiting ? String(waiting).slice(0, 20) : "";
    this.runs.waitsElsewhere(run);
  }

  /** The answer is over, and with it what the person allowed by naming the models. */
  over(request, stopped = false) {
    if (!REQUEST.test(request)) return;
    this.forget();
    this.ended.set(request, { at: Date.now(), stopped });
    this.save();
    if (this.able) this.send({ t: "helper_over", run: request, confirm: true });
  }

  save() {
    const { store } = this.runs;
    store.later(this.file, { device: this.runs.access.device, pending: Object.fromEntries(this.ended) });
    const error = store.flush(ENDS);
    if (error) this.runs.log("save_failed", { error: error.code || error.name });
  }

  get stopping() {
    return [...this.ended.values()].some(({ at, stopped }) => stopped && Date.now() - at <= ALLOWED);
  }

  forget() {
    const before = this.ended.size;
    for (const [request, { at }] of this.ended) if (Date.now() - at > ALLOWED) this.ended.delete(request);
    return before !== this.ended.size;
  }
}
