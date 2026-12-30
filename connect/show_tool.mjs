/**
 * The tool with which the AI of a chat puts pictures into it while it goes on
 * working. Naming one in the text (shown.mjs) does the same, but only with the
 * words around it, and a path that leads nowhere goes unsaid. Here the model
 * has every picture there at once, or hears why not.
 */
export const NAME = "show_pictures";
const MOST = 8;
const TITLE_CHARS = 200;
const refused = (reason) => ({ parts: [reason], failed: true });

export class ShowTool {
  constructor(runs) {
    this.runs = runs;
  }

  /** Not on the side, where a question is one answer. */
  tools(entry) {
    if (this.runs.store.get(entry.chat)?.side_of) return [];
    return [{
      name: NAME,
      description: "Shows the person pictures in the chat right now, while you go on working. They stand there under your last words and stay. When one you showed earlier in this answer no longer holds, because the person turned it down or you built something else, name it in `outdated`, also without a new picture: it is marked, so nobody takes it for the result. Takes picture files you may read (PNG, JPEG, WebP, GIF, SVG) and pictures this chat or one you have read already has (`picture:…`). A picture on the web has to be saved as a file first. You hear for each one whether it is there.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          pictures: {
            type: "array", minItems: 1, maxItems: MOST, description: "Shown beside each other, in this order.",
            items: {
              type: "object", additionalProperties: false, required: ["path"],
              properties: {
                path: { type: "string", description: "Path of the file, absolute or from the working folder." },
                title: { type: "string", description: "What it shows, in a few words in the person's language." },
              },
            },
          },
          outdated: { type: "array", maxItems: MOST, description: "Pictures shown earlier in this answer that no longer hold, by the path you showed them with.", items: { type: "string" } },
        },
      },
    }];
  }

  call(entry, _name, { pictures = [], outdated = [] } = {}, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run?.writer.pictures || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    run.came = true;
    if (!Array.isArray(outdated) || outdated.length > MOST || outdated.some((one) => typeof one !== "string")) return refused(`outdated has to be a list of up to ${MOST} paths.`);
    if (!Array.isArray(pictures) || !(pictures.length || outdated.length) || pictures.length > MOST || pictures.some((one) => typeof one?.path !== "string" || !one.path.trim())) return refused(`pictures has to have 1 to ${MOST} entries, each with a path.`);
    // Before the new ones: the same path can have a new picture in it by now.
    const old = outdated.map((one) => ({ path: one, ids: run.writer.pictures.shownAs(one.trim()) }));
    run.writer.outdate(new Set(old.flatMap(({ ids }) => ids)));
    const said = pictures.map(({ path, title }) => ({ path, ...run.writer.pictures.show(path.trim(), typeof title === "string" ? title.slice(0, TITLE_CHARS) : "") }));
    const there = said.flatMap(({ picture }) => picture || []);
    if (there.length) run.writer.shows(there);
    const missing = said.filter(({ why }) => why);
    const lines = [...old.map(({ path, ids }) => `${path}: ${ids.length ? "marked as outdated." : "was not shown in this answer."}`), ...said.map(({ path, why }) => `${path}: ${why || "stands in the chat now."}`)];
    return { parts: [lines.join("\n")], failed: missing.length === said.length && !old.some(({ ids }) => ids.length) };
  }
}
