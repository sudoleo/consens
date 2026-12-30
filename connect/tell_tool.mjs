/**
 * The tool with which Claude says something to the person while it goes on
 * working, word for word. Its provider hands on longer text between two steps
 * only as a thought of a sentence, whatever `--thinking-display` says, and
 * Claude does not notice: its own record has the whole text. What goes into a
 * tool arrives as it was written. The other providers send such text whole.
 */
import { TELL_TOOL as NAME } from "./policy.mjs";

const refused = (reason) => ({ parts: [reason], failed: true });

export class TellTool {
  constructor(runs) {
    this.runs = runs;
  }

  /** Not on the side, where a question is one answer. */
  tools(entry) {
    if (entry.provider !== "claude" || this.runs.store.get(entry.chat)?.side_of) return [];
    return [{
      name: NAME,
      description: "Says something to the person in the chat right now, word for word, while you go on working. Use it for whatever is longer than a sentence or two between your steps: the answer to a question they asked meanwhile, a list, a table, a result. Text you write between steps without it can reach them shortened to one sentence. Call it together with your next step, so it costs no time. Not for the final answer, which is your text at the end.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["text"],
        properties: { text: { type: "string", description: "What the person reads, in Markdown and in their language." } },
      },
    }];
  }

  call(entry, _name, { text } = {}, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    if (typeof text !== "string" || !text.trim()) return refused("`text` is empty.");
    this.runs.underWay(run);
    run.came = true;
    run.writer.tells(text.trim());
    this.runs.after?.heard(run, { k: "aside", text: text.trim() });
    return { parts: ["The person reads it now. Do not repeat it before your next step."] };
  }
}
