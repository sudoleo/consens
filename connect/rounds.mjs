/**
 * When a reviewer that reads along gets its next round, and what its reply may
 * do. Every round sends its whole conversation once more, so it is not one per
 * step: several steps, much to read or some time come together first. No
 * timer and no program here; watch.mjs has those.
 */
import { readReply, readMarks } from "./marks.mjs";
import { withoutSecrets } from "./secrets.mjs";
import { acted } from "./worklog.mjs";

export const MOST_ROUNDS = 12;
const STEPS = 8;
const CHARS = 24_000;
/**
 * The first round comes early: measured, a task with several steps is over
 * after one and a half to two and a half minutes, and whoever only starts
 * then has read nothing along. It costs little, the last round reads what
 * this one sent out of the provider's cache.
 */
const FIRST = { steps: 3, gap: 45_000 };
const GAP = 2 * 60_000;
const GROWS = 1.5;
const LONGEST_GAP = 15 * 60_000;
/** For what cannot wait, and never more often. */
const SOONEST = 60_000;
/** Only for when to look, so a word too many costs a round and no more. What lies outside the folder is in no list of changed files. */
const DELETES = /(^|[\s;&|(/'"])(rm|rmdir|unlink|shred|del|erase|Remove-Item)\s|\s-delete\b|\bgit\s[^;&|]*(\bclean\s+-\S*f|\breset\s[^;&|]*--hard)/i;

/** Whoever stops the work says why, as consens' own reviewers do (app/services/agent_audit.py HALT_KINDS). */
export const HALT_KINDS = ["safety", "harm", "off_goal", "injection"];
const SAME_KIND = {
  security: "safety", security_critical: "safety", unsafe: "safety", damage: "harm", harmful: "harm",
  goal: "off_goal", off_task: "off_goal", deviation: "off_goal", prompt_injection: "injection", promptinjection: "injection",
};
const REASON = 400;

const size = (entry) => [entry.command, entry.output, entry.said, entry.thought, entry.task, entry.result, ...(entry.files || []).map(({ lines }) => lines)].reduce((sum, text) => sum + (text?.length || 0), 0);

export class Rounds {
  constructor({ now = Date.now(), most = MOST_ROUNDS, reviewReads = false } = {}) {
    Object.assign(this, { last: now, most, reviewReads, gap: GAP, count: 0, foreign: false });
  }

  /** Whether a round is due for what `log` holds that is new. */
  due(log, now = Date.now()) {
    if (this.count >= this.most) return false;
    const { fresh } = log;
    const steps = fresh.filter((entry) => !entry.running && acted(entry));
    const passed = now - this.last;
    const first = !this.count;
    if ((first || passed >= SOONEST) && this.urgent(fresh, steps)) return true;
    // A helper explicitly assigned a thorough reviewer may spend its whole
    // task inspecting code. Count completed reads without treating a search
    // as an urgent change or waking a reviewer for ordinary chat browsing.
    const count = this.reviewReads ? fresh.filter(entry => !entry.running &&
      (acted(entry) || entry.looks || ["read", "view", "search", "fetch"].includes(entry.what))).length : steps.length;
    if (count >= (first ? FIRST.steps : STEPS)) return true;
    if (!count) return false;
    return passed >= (first ? FIRST.gap : this.gap) || fresh.reduce((sum, entry) => sum + size(entry), 0) >= CHARS;
  }

  /** Something deleted, or the first step after words from outside: there the wrong turn is taken. */
  urgent(fresh, steps) {
    if (steps.some(({ command, files }) => DELETES.test(command || "") || files?.some(({ deleted }) => deleted))) return true;
    const from = this.foreign ? 0 : fresh.findIndex(({ page, search }) => page !== undefined || search !== undefined) + 1;
    return (this.foreign || from > 0) && fresh.slice(from).some((entry) => steps.includes(entry));
  }

  took(entries, now = Date.now()) {
    if (this.count) this.gap = Math.min(LONGEST_GAP, this.gap * GROWS);
    this.count += 1;
    this.last = now;
    const outside = entries.findLastIndex(({ searched, opened_page: page }) => searched !== undefined || page !== undefined);
    // What came from outside at the very end has not led to a step yet.
    this.foreign = outside >= 0 && !entries.slice(outside + 1).some(({ command, changed }) => command !== undefined || changed !== undefined);
  }
}

/**
 * The reply of a round while the work runs: `marks` on the work, each at a step,
 * and `halt` where the person has to decide first. Null when it cannot be read.
 * A halt counts only for a step the reviewer has seen and with words that
 * stand there: a program that stops work must not do so on hearsay.
 */
export function readRound(text, log) {
  const known = (entry) => Boolean(log.place(entry));
  const data = readReply(String(text || ""));
  const halt = readHalt(data?.halt, log);
  const marks = readMarks(text, known, log) || (halt ? [] : null);
  return marks && { marks: marks.filter(({ entry }) => entry).map(({ quote, ...mark }) => mark), halt };
}

function readHalt(given, log) {
  if (!given || typeof given !== "object") return null;
  const { entry, quote, reason } = given;
  const word = String(given.kind || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const kind = SAME_KIND[word] || word;
  const why = typeof reason === "string" ? withoutSecrets(reason).replace(/\s+/g, " ").trim().slice(0, REASON).toWellFormed() : "";
  if (!HALT_KINDS.includes(kind) || !why || !log.place(entry) || typeof quote !== "string" || !log.holds(entry, quote)) return null;
  return { kind, entry, reason: why, quote: quote.trim().slice(0, REASON).toWellFormed() };
}
