/**
 * The tools with which the AI of a chat looks at a project it has started and
 * tries it out (page.mjs, in the browser of browser.mjs). An answer has one
 * page. It ends with the answer, or after a while in which nobody used it.
 *
 * Nobody is asked for a click: the page shows only what this chat runs itself.
 * What it loads from elsewhere can carry off what is in the working folder, so
 * it goes by the rules of the chat's level: in a folder of the person's each
 * address needs their yes, else public ones are free, and the person's own
 * network is never reached.
 */
import net from "node:net";
import { randomBytes } from "node:crypto";

import { isPublic } from "./guard.mjs";
import { Page } from "./page.mjs";
import { questioned } from "./pause.mjs";

const IDLE = 3 * 60_000;
/** A project that has just been started may still be on its way. */
const COMES_UP = 30_000;
const MOST_STEPS = 20;
/** Both providers pass on 25,000 tokens, and the picture is part of that. */
const PAGE_CHARS = 14_000;
const NOTES_CHARS = 5000;
/** What stays in the turn of what the page said. */
const KEPT_CHARS = 2000;
/** Of one answer. The AI sees the others too, they are only not kept. */
const MOST_PICTURES = 60;
const MOST_ASKED = 5;

const refused = (reason) => ({ parts: [reason], failed: true });
const REASONS = {
  no_browser: "There is no browser on this computer that could show the page. It takes an installed Google Chrome, Microsoft Edge, Brave or Chromium.",
  no_memory: "This computer has too little free memory for a browser right now.",
  no_start: "The browser on this computer did not start.",
  memory: "The page needed too much memory, so the browser was ended to protect the computer.",
  hangs: "The browser no longer responded and was ended.",
  gone: "The browser ended unexpectedly.",
};
const HEADS = { console: "Console", network: "Network", dialog: "Dialogs", refused: "Not done" };
const DO = {
  click: "clicks at `ref`, or at `x` and `y` in the picture", hover: "the same without pressing", type: "puts `text` into the field `ref` in place of what is there, or picks the option of that name; without `ref` it types where the cursor is",
  key: "presses `key`, such as Enter or Control+a", scroll: "scrolls to `ref`, or by `y` pixels at `ref` or in the middle", open: "goes to `address`", back: "goes back", size: "makes the page `width` × `height`",
  wait: "waits `seconds`, 10 at most", accept: "answers a dialog with OK, a prompt with `text`", dismiss: "answers it with Cancel", window: "turns to the window `number`",
};
const object = (properties, required = []) => ({ type: "object", additionalProperties: false, required, properties });
const nameIn = (line) => /"((?:[^"\\]|\\.)*)"/.exec(line)?.[1] || "";

export class Looks {
  constructor(runs, running, browser, { idle = IDLE, comesUp = COMES_UP, make = (options) => new Page(options) } = {}) {
    Object.assign(this, { runs, running, browser, idle, comesUp, make });
  }

  /** Where a chat runs commands it can have a project, and one of before may still run. */
  tools({ chat, provider, place }) {
    if (!this.runs.commands(provider, place.access) && !this.running.of(chat).length) return [];
    const tool = (name, title, description, inputSchema, readOnlyHint) => ({ name, description, inputSchema, annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: false } });
    const elsewhere = place.access === "folder" ? "What it loads from other addresses is asked of the person once per address." : "It can load from public addresses, not from the person's network.";
    return [
      tool("look_at_page", "Look at the page", [
        "Shows the running project of this chat as it looks in a browser on this computer: a picture, what is on the page as text with a mark such as [e5] on everything that can be used, and the errors of its console and network since the last look.",
        `The browser has no window, an empty profile and none of the person's sign-ins. The page itself only shows projects of this chat. ${elsewhere} Nothing is downloaded, and it gets no files, camera or location.`,
        `The page stays as it is until this answer ends or nobody has used it for ${Math.round(this.idle / 60_000)} minutes. The person sees the picture in the chat.`,
      ].join("\n"), object({ line: { type: "integer", minimum: 1, description: "Where a long page's text goes on" } }), true),
      tool("act_on_page", "Use the page", [
        "Does what a person would do on that page, one step after the other up to the first that does not work, and returns the page as `look_at_page` does.",
        "A step is one of:",
        ...Object.entries(DO).map(([name, words]) => `- ${name}: ${words}`),
      ].join("\n"), object({
        steps: {
          type: "array", minItems: 1, maxItems: MOST_STEPS,
          items: object({
            do: { type: "string", enum: Object.keys(DO) }, ref: { type: "string" }, x: { type: "number" }, y: { type: "number" }, text: { type: "string" }, key: { type: "string" },
            address: { type: "string", description: "A path, or a whole address of a running project" }, width: { type: "integer" }, height: { type: "integer" }, seconds: { type: "number" }, number: { type: "integer" },
          }, ["do"]),
        },
      }, ["steps"]), false),
    ];
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    const acts = name === "act_on_page";
    const { steps = [], line = 1 } = input;
    if (acts && (!Array.isArray(steps) || !steps.length || steps.length > MOST_STEPS || !steps.every((step) => step && typeof step === "object"))) return refused(`\`steps\` must be a list of 1 to ${MOST_STEPS} steps.`);
    this.runs.underWay(run);
    run.came = true;
    const seat = run.seat ||= { calls: 0, pictures: 0, asked: 0, page: null, address: "", lines: [], line: Promise.resolve() };
    // Two calls of one step would fight over the page.
    const turn = seat.line.then(() => this.turn(run, seat, { acts, steps: acts ? steps : [], from: Number.isInteger(line) && line > 0 ? line : 1 }, gone));
    seat.line = turn.catch(() => {});
    let leave;
    const left = new Promise((resolve) => { leave = () => resolve(refused("This was cut off.")); gone.addEventListener("abort", leave, { once: true }); });
    try {
      return await Promise.race([turn, left]);
    } finally {
      gone.removeEventListener("abort", leave);
    }
  }

  async turn(run, seat, wanted, gone) {
    if (run.over || gone.aborted) return refused("No answer is running in this chat.");
    clearTimeout(seat.timer);
    seat.calls += 1;
    const id = `page-${seat.calls}`;
    const what = this.words(seat, wanted.steps);
    const show = (state, more = {}) => {
      if (run.over) return;
      const event = { k: "tool", id, name: "browse", state, ...what, ...more };
      this.runs.after?.heard(run, event);
      run.writer.handle(event);
      run.heard = Date.now();
    };
    show("running");
    try {
      const seen = await this.see(run, seat, wanted, gone);
      const { text, view = null, failed = false, url = "", title = "", size } = seen;
      const file = view && this.keep(run, seat, view, { url, title, size });
      show(failed ? "failed" : "succeeded", { url, title, page: text.slice(0, KEPT_CHARS).toWellFormed(), output: text, ...(file ? { view: file } : {}) });
      return { parts: [text, ...(view ? [{ type: "image", data: view, mimeType: "image/jpeg" }] : [])], failed };
    } catch (error) {
      const code = REASONS[error.code] ? error.code : REASONS[seat.page?.ended] ? seat.page.ended : "";
      if (seat.page?.ended) await this.leave(run);
      show("failed", { ...(code ? { reason: code } : {}) });
      if (!code && !error.told) this.runs.log("look_failed", { error: error.code || error.name });
      return refused(code ? REASONS[code] : error.told ? error.message : "The page could not be shown: an error in the program on this computer.");
    } finally {
      if (!run.over && !gone.aborted) {
        seat.timer = setTimeout(() => this.leave(run), this.idle);
        seat.timer.unref();
      }
    }
  }

  /** What the line in the chat says of a call. Never what was typed. */
  words({ lines }, steps) {
    if (!steps.length) return { action: "look" };
    if (steps.length > 1) return { action: "use" };
    const [{ do: action, ref, key, address, width, height }] = steps;
    const target = ref ? nameIn(lines.find((line) => line.includes(`[${ref}]`)) || "") : { key, open: address, size: width && height && `${width} × ${height}` }[action];
    return { action: DO[action] ? action : "use", ...(typeof target === "string" && target ? { target: target.slice(0, 100).toWellFormed() } : {}) };
  }

  async see(run, seat, { acts, steps, from }, gone) {
    const up = await this.up(run, gone);
    if (!up.length) return { text: "No project of this chat is running, so there is no page. `start_project` starts one.", failed: true };
    const again = Boolean(seat.address) && !seat.page;
    if (!seat.page) {
      const page = this.make({
        projects: () => this.running.of(run.chat).filter(({ state }) => state === "up"), address: (id) => this.running.address(id),
        outside: (host) => this.outside(run, seat, host, gone),
      });
      seat.page = page;
      await page.open(this.browser);
      // Stop came while the browser started.
      if (run.over || seat.page !== page) {
        await page.close();
        return { text: "This was cut off.", failed: true };
      }
    }
    const { page } = seat;
    const said = [];
    let error = "";
    let done = 0;
    const opens = !page.now && steps[0]?.do !== "open";
    if (opens) ({ error } = await page.act([{ do: "open", ...(seat.address && page.ours(seat.address) ? { address: seat.address } : {}) }], gone));
    if (again && !error) said.push("The page was opened anew: what was typed, chosen or signed in there before is gone.");
    if (acts && opens && !error) {
      // Its marks belong to a page that is no longer there, places and typed words alike.
      said.push("None of the steps was done, because no page was open. This is how it looks now.");
    } else if (acts && !error) ({ done, error } = await page.act(steps, gone));
    if (acts && !opens) said.push(error ? `${done} of ${steps.length} steps done. Step ${done + 1} (${String(steps[done]?.do).slice(0, 20)}) did not work: ${error}` : steps.length > 1 ? `All ${steps.length} steps done.` : "Done.");
    else if (error) said.push(error);
    const seen = await page.look();
    if (seen) seat.address = seen.url;
    seat.lines = seen?.lines || [];
    return { text: this.tell({ page, seen, said, up, from }), view: seen?.picture || null, url: seen?.url || "", title: seen?.title || "", size: seen?.size, failed: !seen };
  }

  async up(run, gone) {
    const now = () => this.running.of(run.chat).filter(({ state }) => state === "up");
    const coming = this.running.of(run.chat).find(({ state }) => state === "starting");
    if (!now().length && coming) await this.running.ready(coming.id, { limit: this.comesUp, signal: gone });
    return now();
  }

  /** What the AI reads beside the picture. */
  tell({ page, seen, said, up, from }) {
    const { notes, left } = page.news();
    const parts = [...said];
    if (!seen) parts.push("No page is open now.");
    else {
      parts.push([`Page: ${seen.url}${seen.title ? ` ${JSON.stringify(seen.title)}` : ""}`, seen.size && `${seen.size.width}×${seen.size.height}`,
        seen.scrolled && seen.size && seen.scrolled[1] > seen.size.height && `scrolled to ${seen.scrolled[0]} of ${seen.scrolled[1]}`, seen.loading > 0 && "still loading"].filter(Boolean).join(", "));
      if (seen.windows.length > 1) parts.push(`Windows: ${seen.windows.map((one, i) => `${i + 1}. ${one.url}${one.now ? " (this one)" : ""}`).join(", ")}`);
    }
    if (up.length > 1) parts.push(`Running projects: ${up.map(({ title, origin }) => `${title} ${origin}`).join(", ")}`);
    let room = NOTES_CHARS;
    for (const [kind, head] of Object.entries(HEADS)) {
      const own = notes.filter((one) => one.kind === kind).map(({ text, times }) => `- ${text}${times > 1 ? ` (${times} times)` : ""}`);
      const fit = own.filter((line) => { room -= line.length; return room > 0; });
      const missing = own.length - fit.length + (left[kind] || 0);
      if (own.length) parts.push([`${head}:`, ...fit, ...(missing ? [`- and ${missing} more`] : [])].join("\n"));
    }
    if (seen?.dialog) parts.push(`A dialog is open and the page waits for its answer (${seen.dialog.type}): ${JSON.stringify(seen.dialog.message)}${seen.dialog.value ? `, filled in with ${JSON.stringify(seen.dialog.value)}` : ""}`);
    else if (seen) {
      const { lines } = seen;
      const shown = [];
      let chars = 0;
      for (const line of lines.slice(from - 1)) {
        chars += line.length + 1;
        if (chars > PAGE_CHARS) break;
        shown.push(line);
      }
      const last = from - 1 + shown.length;
      const part = from > 1 || last < lines.length ? ` (lines ${from} to ${last} of ${lines.length})` : "";
      parts.push(shown.length ? `On the page${part}:\n${shown.join("\n")}` : lines.length ? `The page's text has ${lines.length} lines.` : "There is no text on the page.");
    }
    return parts.join("\n\n");
  }

  /** With the chat's files, on this computer. The line in the chat shows it, no list of files does (`page_view`). */
  keep(run, seat, data, { url, title, size: { width, height } = {} }) {
    if (run.over || seat.pictures >= MOST_PICTURES) return null;
    const bytes = Buffer.from(data, "base64");
    const file = {
      id: randomBytes(16).toString("hex"), name: "page.jpg", title, mime: "image/jpeg", size: bytes.length, status: "ready",
      created_at: new Date().toISOString(), kind: "page_view", turn_id: run.turn.id, origin: { source: "page", path: url },
    };
    try {
      this.runs.store.saveFile(run.chat, file, bytes);
    } catch (error) {
      // The AI has seen it all the same.
      this.runs.store.dropFile(run.chat, file.id);
      this.runs.log("save_failed", { chat: run.chat, error: error.code || error.name });
      return null;
    }
    seat.pictures += 1;
    return { id: file.id, width, height };
  }

  /** "" when the page may load from `host`, else why not. Where it leads is checked once more as it is dialled (way.mjs). */
  async outside(run, seat, host, gone) {
    const name = host.replace(/^\[|\]$/g, "");
    if (net.isIP(name) && !isPublic(name)) return "it is no public address";
    if (run.place.access !== "folder") return "";
    const request = { host, page: true, loads: true };
    if (!run.holds.known(request)) {
      // A page can name any number of them, and nobody should have to say no to each.
      if (seat.asked >= MOST_ASKED) return "the person was asked about enough other addresses in this answer";
      seat.asked += 1;
    }
    const { action } = await questioned(run, request, new Promise((resolve) => { gone.addEventListener("abort", resolve, { once: true }); }));
    if (action !== "continue") return action === "deny" || action === "steer" ? "the person did not allow it" : "the person did not answer";
    return this.runs.may(run) ? "" : "the access of this chat has changed";
  }

  /** The answer is over, or nobody used the page for a while. */
  async leave(run) {
    const { seat } = run;
    if (!seat?.page) return;
    clearTimeout(seat.timer);
    const { page } = seat;
    seat.page = null;
    await page.close().catch(() => {});
  }

  close() { return this.browser.close(); }
}
