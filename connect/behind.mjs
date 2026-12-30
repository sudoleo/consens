/**
 * Commands that go on behind the answer. Claude Code reads a message of the
 * person's only between two steps, so a long command would keep it waiting.
 * While one waits, the command moves into Claude Code's background: it keeps
 * running with the rights it had, the model reads the message at once, and
 * Claude Code gives it the command's result when there is one.
 *
 * The model can ask for several calls in one message, and reads nothing before
 * the last of them. Those after a moved command would begin without its result
 * and keep the message waiting, so they do not begin (`refused`): the model has
 * them back with the message and decides anew.
 *
 * Nothing else goes there. What the model asks to have in the background runs
 * in the foreground (`inFront`), a moved command gets no more time than it had,
 * and the answer ends only when none is left, or takes them with it on a Stop.
 */
import { TASK_TOOLS } from "./plan.mjs";
import { LONGEST_COMMAND, TELL_TOOL } from "./policy.mjs";

/** What Claude Code gives a command that names no limit of its own. */
const COMMAND_LIMIT = 120_000;
/** Claude Code can show a command before it is able to move it. */
const AGAIN = 1000;
const ATTEMPTS = 15;
/** With the end of a command Claude Code goes on by itself, at once. */
const WAKE = 3000;
/** Over in a moment, or long to write once more: these never keep a message waiting enough to be given back for it alone. */
const BRIEF = new Set(["Read", "Write", "Edit", "NotebookEdit", ...TASK_TOOLS, `mcp__consens__${TELL_TOOL}`]);

/** What the model reads as the result of a call that did not begin. */
const AFTER_MOVED = "Not run: the person wrote to you, so the command before this one was moved to the background, where it goes on. Reply to them first. Then make this call again if it is still needed; if it needs that command's result, wait for it.";
const AFTER_OTHERS = "Not run: the person wrote to you. Read their message first, then make this call again if it is still needed.";

/** The input without the wish to run in the background, for Claude Code's question before each command. Says nothing about whether the command may run. */
export function inFront(input) {
  if (!input?.run_in_background) return null;
  const { run_in_background: _, ...rest } = input;
  return rest;
}

export class Behind {
  /**
   * `ask` puts a request to Claude Code and resolves to its answer, `wanted`
   * says whether a message waits, `overdue` whether it has for a while,
   * `changed` hears what became of a moved command, and `free` that the answer
   * may end now.
   */
  constructor({ ask, wanted, overdue = () => false, changed, free, limit = COMMAND_LIMIT }) {
    Object.assign(this, { ask, wanted, overdue, changed, free, limit });
    /** Every call that is not over, in the order the model made them. */
    this.calls = new Map();
    this.writing = "";
    /** The model's last message with a call, those that a command was moved out of, and the calls that were given back. */
    this.last = "";
    this.left = new Set();
    this.back = new Set();
    /** A command ended, and the model does not know yet. */
    this.unread = false;
    this.wake = null;
  }

  /** Whether something of the answer still runs, or the model is about to be told of its end. */
  get busy() {
    return this.unread || this.moved.length > 0;
  }

  /** Whether a command runs that still has time. A build can say nothing for longer than any model. */
  get atWork() {
    return [...this.calls.values()].some((call) => call.command && call.task && Date.now() < call.since + call.limit);
  }

  get moved() {
    return [...this.calls.values()].filter((call) => call.moved);
  }

  called(id, name, input, message) {
    if (this.calls.has(id)) return;
    this.calls.set(id, { id, message, follows: Boolean(message) && this.last === message, command: name === "Bash", limit: Math.min(Number(input?.timeout) || this.limit, LONGEST_COMMAND), task: "", moved: false, asking: false, asked: null });
    this.last = message;
  }

  /** Asked before each call of the answer's own begins: why it may not, or "". */
  async refused(id, name) {
    const call = this.calls.get(id);
    if (!call?.follows) return "";
    // Claude Code can begin the next call before its word that this one moved is here.
    await Promise.all([...this.calls.values()].filter((other) => other !== call && other.message === call.message).map(({ asked }) => asked));
    const why = this.left.has(call.message) ? AFTER_MOVED : !BRIEF.has(name) && this.overdue() ? AFTER_OTHERS : "";
    if (why) this.back.add(id);
    return why;
  }

  /** Whether this call was given back, asked once with its result. */
  gaveBack(id) {
    return this.back.delete(id);
  }

  /** The model writes a message, or is done with it (""). Claude Code may begin a step before the message is whole. */
  writes(message) {
    this.writing = message;
    if (!message) this.look();
  }

  /** Whether the step is over for the answer as well. One that was moved is not. */
  returned(id) {
    if (this.calls.get(id)?.moved) return false;
    this.calls.delete(id);
    this.look();
    return true;
  }

  /** Claude Code's own news about a command. */
  system(event) {
    if (event.subtype === "status" && event.status === "requesting") this.heard();
    const call = event.tool_use_id ? this.calls.get(event.tool_use_id) : [...this.calls.values()].find(({ task }) => task && task === event.task_id);
    if (!call) return;
    if (event.subtype === "task_started") {
      call.task = event.task_id;
      call.since = Date.now();
      // Its time is up, and nobody asked for more.
      if (event.is_backgrounded) {
        this.behind(call);
        this.end(call);
      } else this.look();
    } else if (event.subtype === "task_updated" && event.patch?.is_backgrounded) this.behind(call);
    else if (event.subtype === "task_notification" && call.moved) this.over(call, event);
  }

  behind(call) {
    if (call.moved) return;
    call.moved = true;
    // Its time was up otherwise, and that is no message.
    if (call.asked) this.left.add(call.message);
    call.timer = setTimeout(() => this.end(call), Math.max(0, call.since + call.limit - Date.now()));
    this.changed(call.id, { behind: true });
  }

  over(call, { status, summary }) {
    clearTimeout(call.timer);
    this.calls.delete(call.id);
    const code = /exit code (\d+)/.exec(summary || "");
    this.changed(call.id, { behind: false, state: code || status === "completed" ? "succeeded" : "failed", ...(code ? { exit_code: Number(code[1]) } : {}) });
    this.unread = true;
    if (this.held) this.expect(status === "stopped" ? 0 : WAKE);
  }

  /** The model gets to know of everything so far with its next request. */
  heard() {
    this.unread = false;
    clearTimeout(this.wake);
  }

  /** The model has said its last word, and `busy` is what keeps the answer open. */
  hold(held) {
    this.held = held;
    if (held && this.unread && !this.moved.length) this.expect(WAKE);
    if (!held) clearTimeout(this.wake);
  }

  expect(wait) {
    clearTimeout(this.wake);
    if (this.moved.length) return;
    this.wake = setTimeout(() => {
      this.unread = false;
      this.free();
    }, wait);
  }

  look() {
    if (this.writing || !this.wanted()) return;
    for (const call of this.calls.values()) if (call.command && call.task && !call.moved && !call.asking) this.move(call);
  }

  async move(call) {
    call.asking = true;
    for (let i = 0; i < ATTEMPTS && this.calls.get(call.id) === call && !call.moved && !this.writing && this.wanted(); i += 1) {
      call.asked = this.ask({ subtype: "background_tasks", tool_use_id: call.id }).then((answer) => {
        if (answer?.backgrounded) this.left.add(call.message);
        return answer;
      });
      const answer = await call.asked;
      // An older one does not know the request, and then the message waits as before.
      if (answer?.backgrounded !== false) break;
      await new Promise((resolve) => { setTimeout(resolve, AGAIN).unref(); });
    }
    call.asking = false;
  }

  end(call) {
    this.ask({ subtype: "stop_task", task_id: call.task });
  }

  /** With the answer nothing goes on. */
  close() {
    clearTimeout(this.wake);
    for (const call of this.moved) {
      clearTimeout(call.timer);
      this.end(call);
    }
    this.calls.clear();
    this.unread = false;
  }
}
