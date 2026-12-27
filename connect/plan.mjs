/**
 * The list of what an answer still has to do, as Claude Code and Codex keep it,
 * in the one form the page draws for every agent (app/services/agent_plan.py).
 * Every state of it is the whole list.
 */
const MOST = 20;
const CHARS = 200;
const STATES = { pending: "pending", in_progress: "in_progress", inProgress: "in_progress", completed: "completed" };

/** `steps`: `{id, content, status}`. A longer list loses what is done already first, and then its end. */
export function planOf(steps) {
  const items = steps.flatMap(({ id, content, status }) => {
    const words = String(content ?? "").replace(/\s+/g, " ").trim().slice(0, CHARS).toWellFormed();
    return words ? [{ ...(id ? { id: String(id).slice(0, 40) } : {}), content: words, status: STATES[status] || "pending" }] : [];
  });
  for (let over = items.length - MOST; over > 0; over -= 1) {
    const done = items.findIndex(({ status }) => status === "completed");
    items.splice(done < 0 ? items.length - 1 : done, 1);
  }
  return items;
}

export const codexPlan = (plan) => planOf((Array.isArray(plan) ? plan : []).map((entry) => ({ content: entry?.step, status: entry?.status })));

/** So many steps without a change to an open list, and the model hears what the list still says. */
const LEFT_BEHIND = 6;

/** The tools Claude Code keeps its list with. They touch nothing but that list. */
export const TASK_TOOLS = ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"];

/**
 * Claude Code tells only what changes, by the number of a task, so the list is
 * put together here. It belongs to the session: `known` are the items an
 * earlier process of the same one left.
 */
export class ClaudeTasks {
  constructor(known = []) {
    this.calls = new Map();
    this.tasks = new Map(known.filter(({ id }) => id).map((item) => [item.id, item]));
    this.steps = 0;
    this.fresh();
  }

  /** A new question. What was finished before is no part of its list. */
  fresh() {
    if ([...this.tasks.values()].every(({ status }) => status === "completed")) this.tasks.clear();
  }

  /**
   * After each step of the answer: what the person reads in the list, once the
   * work went on for a while without it, else null. Models keep it for
   * themselves and tick everything off at the end, but somebody watches it.
   */
  behind(tool) {
    this.steps = TASK_TOOLS.includes(tool) || !this.open() ? 0 : this.steps + 1;
    if (this.steps < LEFT_BEHIND) return null;
    this.steps = 0;
    const list = [...this.tasks.values()].map(({ id, content, status }) => `#${id} ${JSON.stringify(content)}: ${status}`);
    return `The person follows the task list while you work. It has not changed for ${LEFT_BEHIND} steps and still says: ${list.join("; ")}.`;
  }

  /** Whether something of it is left to do. */
  open() {
    return [...this.tasks.values()].some(({ status }) => status !== "completed");
  }

  called(id, name, input) {
    if (TASK_TOOLS.includes(name)) this.calls.set(id, { name, input: input || {} });
  }

  /** The list after a call, or null where it says nothing new. */
  returned(id, result) {
    const call = this.calls.get(id);
    this.calls.delete(id);
    return call && result && this.change(call, result) ? planOf([...this.tasks.values()]) : null;
  }

  change({ name, input }, result) {
    if (name === "TaskList" && Array.isArray(result.tasks)) {
      this.tasks = new Map(result.tasks.filter((task) => task?.id).map(({ id, subject, status }) => [String(id), { id: String(id), content: subject, status }]));
      return true;
    }
    if (name === "TaskCreate" && result.task?.id) {
      const id = String(result.task.id);
      this.tasks.set(id, { id, content: result.task.subject || input.subject, status: "pending" });
      return true;
    }
    const id = String(input.taskId ?? "");
    const task = this.tasks.get(id);
    if (name !== "TaskUpdate" || result.success === false || !task) return false;
    if (input.status === "deleted") return this.tasks.delete(id);
    this.tasks.set(id, { id, content: input.subject || task.content, status: STATES[input.status] || task.status });
    return true;
  }
}
