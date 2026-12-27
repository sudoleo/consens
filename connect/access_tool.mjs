/**
 * The tool with which the AI of a chat asks for the whole computer, when the
 * task cannot be done in the folder it works in. It writes its reason into the
 * turn and changes nothing: the page shows a card under the answer, and only a
 * signed message of the person's raises the level (access.mjs `place`).
 *
 * Whoever may not have it anyway is not offered it: a chat with a message
 * nobody signed keeps its folder, and one on the side works nowhere.
 */
export const NAME = "ask_for_access";
const REASON_CHARS = 300;
const refused = (reason) => ({ parts: [reason], failed: true });

export class AccessTool {
  constructor(runs) {
    this.runs = runs;
  }

  tools(entry) {
    const chat = this.runs.store.get(entry.chat);
    // Before its first message a chat does not say yet, and the program reads this list once, as it opens (runs.mjs `warmUp`).
    if (!chat || chat.side_of || !(chat.signed ?? entry.signed) || chat.project?.access === "all") return [];
    return [{
      name: NAME,
      description: "Asks the person to let this chat work on the whole computer instead of only in its folder. For when the task needs a file, a program or a place that is out of reach here. It changes nothing: they see a card with your reason under your answer. If they allow it there, this same chat goes on with the wider access by their next message; no new chat is needed.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["reason"],
        properties: { reason: { type: "string", description: `What is needed outside the folder and what for, in one sentence in the person's language. At most ${REASON_CHARS} characters.` } },
      },
      annotations: { title: "Ask for access", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }];
  }

  call(entry, _name, { reason } = {}, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    run.came = true;
    if (run.planned || !run.raises) return refused("The person cannot be asked here. They can change the access of this chat in the menu above it.");
    const text = typeof reason === "string" ? reason.trim() : "";
    if (!text || text.length > REASON_CHARS) return refused(`reason has to have 1 to ${REASON_CHARS} characters.`);
    run.turn.access_wanted = { access: "all", reason: text };
    run.writer.prepared("access", NAME);
    return { parts: ["The card stands under your answer when it ends. Nothing has changed yet: the person decides. Do what is possible without it and end your answer."] };
  }
}
