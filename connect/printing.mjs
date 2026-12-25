import { tail } from "./answer.mjs";

/** The end of it is what somebody watching wants to see. */
const SHOWN = 1500;
/** A build writes without a pause, and every piece shown stays in the running answer's window (live.mjs). So the longer a command runs, the rarer it says something. */
const FIRST_MS = 1000;
const LAST_MS = 10_000;

/** What running commands have written so far, gathered so that it goes out now and then instead of with every line. */
export class Printing {
  constructor(show, { first = FIRST_MS, last = LAST_MS } = {}) {
    Object.assign(this, { show, first, last });
    this.commands = new Map();
  }

  add(id, piece) {
    if (typeof id !== "string" || typeof piece !== "string" || !piece) return;
    if (!this.commands.has(id)) this.commands.set(id, { text: "", wait: this.first, timer: null });
    const command = this.commands.get(id);
    // More than is shown, so that `tail` still marks what is left out.
    command.text = (command.text + piece).slice(-2 * SHOWN);
    command.timer ||= setTimeout(() => {
      command.timer = null;
      command.wait = Math.min(this.last, command.wait * 1.5);
      this.show(id, tail(command.text, SHOWN));
    }, command.wait).unref();
  }

  /** One command is over, or all of them. */
  end(only) {
    for (const [id, { timer }] of this.commands) {
      if (only !== undefined && id !== only) continue;
      clearTimeout(timer);
      this.commands.delete(id);
    }
  }
}
