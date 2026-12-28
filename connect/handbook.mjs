/**
 * The tool with which the AI of a chat reads the handbook of consens.io: what
 * the app can do, where things are and what to do when something fails. The
 * same one consens' own agent reads (app/services/handbook.py). It lies on the
 * server, so what it says of a feature is as new as the feature and this
 * program needs no update for it.
 *
 * What was asked goes to consens and nowhere else, and neither side writes it
 * down.
 */
import { askConsens } from "./ask_consens.mjs";

export const NAME = "read_handbook";
/** What the server takes; the rest of a longer question says nothing new. */
const QUESTION_CHARS = 500;
const ONE_REQUEST = 15_000;
const LONGEST = 20_000;
const refused = (reason) => ({ parts: [reason], failed: true });

export class Handbook {
  constructor(runs, { base, token }, { longest = LONGEST } = {}) {
    Object.assign(this, { runs, base, token, longest });
    /** Whether the server at the other end has it. */
    this.able = false;
  }

  tools() {
    if (!this.able) return [];
    return [{
      name: NAME,
      description: "Reads the handbook of consens.io, the app this chat runs in: what it can do, where things are and what they are called there, limits, and what to do when something fails.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: { question: { type: "string", description: "Question or topic in the person's words. Without it: the list of topics." } },
      },
      annotations: { title: "Handbook of consens.io", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }];
  }

  async call(entry, _name, { question } = {}, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    run.came = true;
    const text = typeof question === "string" ? question.trim().slice(0, QUESTION_CHARS).toWellFormed() : "";
    const said = await askConsens(this, "/connect/handbook", { question: text }, { longest: this.longest, once: ONE_REQUEST, gone, read: (answer) => answer });
    if (!said || typeof said !== "object" || said.code) return refused("The handbook cannot be reached right now. The guide to one's own plans is at https://consens.io/help/connect.");
    if (!run.over) run.writer.looked(NAME);
    return { parts: [JSON.stringify(said)] };
  }
}
