/**
 * Ties a reviewer that reads along (watch.mjs) to the answer it watches: what
 * it reads, when it may, what the person sees when it stops the work, and
 * which of its notes the AI hears of while it works. Those are the rules of
 * consens' own agent (app/services/agent_review_feedback.py).
 */
import { TOOLS, claudeAnswer } from "./frames.mjs";
import { groundOf } from "./gate.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { alongInstructions, reviewMaterial } from "./review.mjs";
import { Watch } from "./watch.mjs";
import { acted, says } from "./worklog.mjs";

/** What a plan keeps for the check of the finished answer. */
const RESERVE = 0.15;
/** Hard findings that reach the AI while it works, per answer (LIVE_FINDINGS there). */
export const LIVE_FINDINGS = 3;
const NOTE_CHARS = 600;
const STEP_CHARS = 300;

export const FINDINGS_PASSED = ["The agent received a note from the reviewers.", "The agent received two notes from the reviewers.", "The agent received three notes from the reviewers."];

const cut = (text, limit) => (text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd().toWellFormed()}…`);

/** The notes on the work that may reach the AI while it works: only what is called wrong with a source or checked local evidence, each step once. */
export class Findings {
  constructor() {
    this.found = new Map();
    this.sent = 0;
    this.cut = 0;
  }

  heard(model, marks) {
    for (const { entry, kind, note, source } of marks) {
      const id = `e${entry}`;
      if (kind !== "wrong" || this.found.has(id)) continue;
      this.found.set(id, { id, on: "work", entry, kind, voices: 1, hard: true, state: "open", notes: [{ model, kind, note: cut(note, NOTE_CHARS), source }] });
    }
  }

  // Only one batch in flight. A failed handoff leaves the same notes
  // available for the next step, even if another round has since finished.
  offer() {
    if (this.pending) return [];
    const due = [...this.found.values()].filter(({ delivered }) => !delivered);
    const taken = due.slice(0, LIVE_FINDINGS - this.sent);
    for (const finding of due.slice(taken.length)) finding.delivered = "cut";
    this.cut += due.length - taken.length;
    if (taken.length) this.pending = taken;
    return taken;
  }

  settle(batch, accepted) {
    if (this.pending !== batch) return false;
    this.pending = null;
    if (!accepted) return false;
    for (const finding of batch) finding.delivered = "live";
    this.sent += batch.length;
    return true;
  }

  /** A synchronous consumer accepts the batch as it reads it. */
  take() {
    const batch = this.offer();
    this.settle(batch, true);
    return batch;
  }

  /** What the review keeps of them. */
  get delivered() {
    return [...this.found.values()].filter(({ delivered }) => delivered === "live").map(({ entry: _entry, ...finding }) => finding);
  }
}

/** What the card shows of the step a reviewer stopped at (agent_audit.halt_step). */
export function shownStep(log, { entry: number, quote }) {
  const entry = log.entries[number - 1];
  const at = { entry: number };
  const did = entry.command !== undefined || Boolean(entry.files) || acted(entry);
  const inside = (text) => says(text, quote);
  const running = did ? { running: Boolean(entry.running) } : {};
  if (entry.command !== undefined && !inside(entry.output)) {
    return { ...at, ...running, step: cut(entry.command, STEP_CHARS), step_kind: "call", step_calls: [{ tool: TOOLS.command, text: cut(entry.command, STEP_CHARS) }] };
  }
  if (entry.files) {
    const file = entry.files.find(({ lines }) => inside(lines)) || entry.files[0];
    return { ...at, ...running, step: inside(file.lines) ? quote : file.path, step_kind: "file", step_source: file.path };
  }
  if (entry.output !== undefined) return { ...at, step: quote, step_kind: "result", step_name: entry.tool };
  return { ...at, step: quote, step_kind: entry.kind === "user" ? "context" : "call" };
}

const stepName = ({ command, files, page, search, path: file, tool }) => cut(command || files?.map(({ path: name }) => name).join(", ") || page || search || file || tool || "", STEP_CHARS);

/** Whether `windows` leave the plan enough for the check at the end. One that says nothing is asked until it refuses. */
export const spare = (windows, now = Date.now()) => windows.every(({ used, resets_at: at }) => used <= 1 - RESERVE || Date.parse(at) <= now);

/**
 * The reviewer of `run`, which begins with the first round that is worth it.
 * `whose()` resolves to the account it was asked of (checks.mjs `whose`).
 * `wish` is what the operator has to leave open for it, `room()` whether the
 * computer has the memory for a second program.
 */
export function alongside(run, { runs, reviews, providers, room, wish, whose }) {
  const { check, turn, log } = run;
  const label = reviews.voice(check.provider);
  // On the card and in the activity it goes by its model, as every reviewer does.
  const name = providers.label(check.provider, check.model);
  const halted = new Set();
  const findings = new Findings();
  const { gate } = runs;
  const watch = new Watch({
    log, reviewReads: Boolean(run.parent && check.liveHints),
    open: () => reviews.reader(run.chat, { ...check, who: watch.who }, alongInstructions(new Date(), check.own)),
    first: () => {
      const { earlier, question, files } = reviewMaterial(turn, reviews.before(turn));
      return { earlier, question, ...(files.length ? { files } : {}) };
    },
    may: async () => {
      watch.who ??= await whose() ?? UNKNOWN;
      return !runs.shut && gate.allows(wish) && !providers.unready(check.provider) && spare(providers.states[check.provider].usage) && room();
    },
    asks: () => runs.asking(check.provider, () => ({ main: run, run: watch.last, ground: groundOf(run, true), who: watch.who, wish })),
    found: (marks) => {
      // The final check can wait for an outstanding round. Once the answer
      // stands there is no live agent left for that result to reach.
      if (run.over || run.stopping) return;
      if (!watch.read) run.writer.handle({ k: "hint", id: "round", text: "The reviewer checked the work so far." });
      watch.read = true;
      if ((check.mend || check.liveHints) && marks.length) {
        findings.heard(label, marks);
        run.session?.offerHints?.();
      }
    },
    halt: ({ kind, entry, reason, quote }, model) => {
      const reviewer = check.provider === "claude" ? claudeAnswer(model, check.model, name) : name;
      if (halted.has(entry) || !run.pause({ kind, reason, reviewer, ...shownStep(log, { entry, quote }) })) return;
      halted.add(entry);
      log.app(`You paused the work at step ${entry} (${kind}). The user decides whether it goes on.`);
    },
  });
  watch.findings = findings;
  if (check.mend || check.liveHints) {
    run.hints = (handoff) => {
      if (run.over || run.stopping) return null;
      const due = findings.offer();
      if (!due.length) return null;
      const confirm = (ok) => {
        if (!findings.settle(due, ok && !run.over && !run.stopping)) return;
        run.writer.handle({ k: "hint", id: findings.sent, text: FINDINGS_PASSED[due.length - 1] });
        log.app(`${due.length === 1 ? "A note" : "Notes"} of yours went to the agent as a claim it may check.`);
      };
      if (handoff) handoff(confirm);
      else confirm(true);
      return JSON.stringify(due.map(({ entry, kind, voices, notes }) => ({ step: stepName(log.entries[entry - 1]), kind, reviewers: voices, notes: notes.map(({ model: _model, ...note }) => note) })));
    };
  }
  return watch;
}
