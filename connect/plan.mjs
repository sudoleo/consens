/**
 * The list a model keeps of a longer task, in the shape consens' own agent
 * gives the page for its plan (`update_plan`): every change says the whole list.
 */
const STEPS = 20;
const WORDS = 200;
/** Claude Code's words, then Codex'. */
const STATES = { completed: "completed", in_progress: "in_progress", inProgress: "in_progress" };

/** `steps` as either program names them, or [] where nothing can be read. */
export function planOf(steps) {
  const items = [];
  for (const one of Array.isArray(steps) ? steps : []) {
    const words = String(one?.content ?? one?.step ?? "").replace(/\s+/g, " ").trim();
    if (words) items.push({ content: words.length > WORDS ? `${words.slice(0, WORDS - 1).toWellFormed()}…` : words, status: STATES[one.status] || "pending" });
  }
  return items.slice(0, STEPS);
}

/** Says a plan once: programs repeat it unchanged. */
export class Plan {
  constructor(emit) {
    this.emit = emit;
    this.count = 0;
    this.told = "";
  }

  /** Whether every step of it is done. */
  says(steps) {
    const items = planOf(steps);
    const now = JSON.stringify(items);
    if (items.length && now !== this.told) {
      this.told = now;
      this.count += 1;
      this.emit({ k: "plan", id: `plan-${this.count}`, items });
    }
    return items.length > 0 && items.every(({ status }) => status === "completed");
  }
}
