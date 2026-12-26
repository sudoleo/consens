/**
 * The tool with which the AI of a chat gives an order to the person's cloud
 * computer, their workspace at consens. consens' own agent carries it out there
 * (app/services/connect_cloud.py), paid by the day's allowance. Here it is a
 * helper like those of consens (consens_helpers.mjs): it stands with the others,
 * is stopped like them, and nothing of it runs on this computer.
 *
 * The person allows it with @Cloud in a message or once for a chat, on a card.
 * The yes goes through the server, which starts nothing without it, so a yes
 * that this program alone knows of is worth nothing.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { entryOf } from "./changes.mjs";
import { questioned } from "./pause.mjs";
import { deriveTitle } from "./store.mjs";
import { MAX_FILE, fileName, placeAttachment, snapshot } from "./workspace.mjs";

/** As the server names it (connect_cloud.py CLOUD_MODEL). */
export const CLOUD = "cloud-computer";
export const CLOUD_TOOL = "use_cloud_computer";
const LABEL = "Cloud computer";
/** As long as a message at consens may be; a longer one is refused there (connect_cloud.py). */
const TASK_CHARS = 8000;
const MOST_FILES = 20;
// The server holds a whole download in memory. Large files travel alone.
const TOGETHER = 3;
const small = ({ size }) => Number.isSafeInteger(size) && size > 0 && size <= 1024 * 1024;
const MIME = /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/;
const FILE_ID = /^[0-9a-f]{32}$/;
/** All files of one order. */
const LONGEST = 180_000;
const ONE_REQUEST = 60_000;
const AGAIN = 1000;

const refused = (reason) => ({ parts: [`${reason} Nothing was started.`], failed: true });
const pause = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** Stands in the message like the models named in it (consens_helpers.mjs). */
export const cloudNote = (cloud) => (cloud === "named" ? `\n\n[Named with @: the person wants \`${CLOUD_TOOL}\` used for this answer]` : "");

export class Cloud {
  constructor(runs, { base, token, longest = LONGEST, again = AGAIN }) {
    Object.assign(this, { runs, base, token, longest, again });
    /** Whether this account has a cloud computer and the server at the other end knows how. */
    this.able = false;
  }

  tools() {
    if (!this.able) return [];
    return [{
      name: CLOUD_TOOL,
      description: [
        "Gives an order to the person's cloud computer: a Linux computer of their own at consens, with a browser, a command line and files, apart from this computer. An agent of consens carries the order out there.",
        "That agent sees only the text in `task`, nothing of this conversation and no files of this computer. The call returns when the work is over, with its final text. Files and pictures it brings back appear in this chat.",
        "Its browser stays signed in where the person signed in before. Its files are deleted after each order.",
        "The person can watch it, answers its questions and can take over its browser themselves. If they write to you meanwhile, the call returns at once and the work goes on: `wait_for_helpers` waits for it again, `stop_helper` ends it.",
        "It works on one order at a time, counts as one of the helpers of this answer and uses the person's daily allowance at consens. Where the person has not named it with @Cloud, they are asked once in this chat.",
      ].join("\n"),
      inputSchema: {
        type: "object", additionalProperties: false, required: ["title", "task"],
        properties: {
          title: { type: "string", description: "A few words the person sees" },
          task: { type: "string", description: `Everything the agent there gets to know, in up to ${TASK_CHARS} characters` },
        },
      },
      annotations: { title: "Use the cloud computer", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }];
  }

  async call(entry, _name, input, gone) {
    const { helpers } = this.runs;
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    // Whoever the server would hear the yes from is not there.
    if (run.unprompted) return refused("This answer began by itself, and the cloud computer is used only in one the person asked for.");
    const title = deriveTitle(typeof input.title === "string" ? input.title : "");
    const task = typeof input.task === "string" ? input.task.trim().toWellFormed() : "";
    if (!title || !task) return refused("It needs a `title` and a `task`.");
    if (task.length > TASK_CHARS) return refused(`\`task\` is longer than ${TASK_CHARS} characters.`);
    const room = () => {
      const { most, used } = helpers.room(run);
      return used < most ? "" : `One answer can have ${most} helpers, and ${used} have been used.`;
    };
    const full = room();
    if (full) return refused(full);
    run.came = true;
    const no = run.cloud ? "" : await this.asked(run, { title, task }, gone);
    if (no) return refused(no);
    if (run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    return room() ? refused(room()) : helpers.handOver(run, [{ title, task, provider: "consens", modelId: `consens:${CLOUD}`, model: CLOUD, label: LABEL, family: "cloud", effort: "", effortId: "default" }], gone);
  }

  /** The person's word on the card: "" for a yes, else what the model is told. */
  async asked(run, cloud, gone) {
    const withdrawn = new Promise((resolve) => { gone.addEventListener("abort", resolve, { once: true }); });
    const { action, text } = await questioned(run, { cloud }, withdrawn);
    if (action !== "continue") {
      return `${action === "timeout" ? "The person did not answer whether the cloud computer may be used." : "The person does not want the cloud computer used for this answer."}${text ? ` They wrote: ${text}` : ""}`;
    }
    run.cloud = true;
    // After a crash the next program tells consens that this answer is over.
    run.turn.named = true;
    this.runs.saveNow(run);
    return "";
  }

  /**
   * Brings the files of an order into the chat it was given in. Returns what the
   * model is told of them. `helper` is the run that gave the order.
   */
  async take(helper, given) {
    const { parent: { run } } = helper;
    const files = (Array.isArray(given) ? given : []).slice(0, MOST_FILES).filter((file) => FILE_ID.test(file?.id) && typeof file.name === "string");
    if (!files.length) return "";
    const leaving = new AbortController();
    helper.halted.then(() => leaving.abort());
    const signal = AbortSignal.any([leaving.signal, AbortSignal.timeout(this.longest)]);
    const here = [];
    const missing = [];
    for (let at = 0; at < files.length;) {
      const batch = [files[at++]];
      if (small(batch[0])) {
        while (at < files.length && batch.length < TOGETHER && small(files[at])) batch.push(files[at++]);
      }
      const pending = batch.map((file) => signal.aborted ? null : this.fetch(`/${helper.chat}/files/${file.id}`, signal));
      // Arrival order must not decide which of two files gets the original name.
      for (const [index, file] of batch.entries()) {
        const name = fileName(file.name);
        const bytes = await pending[index];
        const kept = bytes && !run.over && !leaving.signal.aborted ? this.keep(run, { ...file, name }, bytes) : null;
        if (kept) here.push(kept);
        else missing.push(name);
      }
    }
    return [
      here.length ? `Files it brought, which the person sees in this chat: ${here.map(({ name, at }) => `${name}${at ? ` (at ${at})` : ""}`).join(", ")}.${here.some(({ at }) => !at) ? " Those without a place cannot be opened from here in this answer." : ""}` : "",
      missing.length ? `Files that did not arrive: ${missing.join(", ")}.` : "",
    ].filter(Boolean).join(" ");
  }

  /** Asked again while the line is away. Null when the file does not come. */
  async fetch(address, signal) {
    for (;;) {
      try {
        const response = await fetch(`${this.base}/connect/cloud${address}`, {
          redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(ONE_REQUEST)]), headers: { authorization: `Bearer ${this.token}` },
        });
        if (response.ok) {
          const bytes = Buffer.from(await response.arrayBuffer());
          return bytes.length && bytes.length <= MAX_FILE ? bytes : null;
        }
        await response.body?.cancel();
        if (![429, 502, 503, 504].includes(response.status)) return null;
      } catch { /* the line is being opened anew */ }
      if (!signal.aborted) await pause(this.again, signal);
      if (signal.aborted) return null;
    }
  }

  /** `{ name, at }`: as a file of the chat and, where this answer may read it, at a place the model can open. Null where the disk is full or the chat is gone. */
  keep(run, { name, mime, width, height }, bytes) {
    const { store } = this.runs;
    if (!store.get(run.chat) || this.runs.going.has(run.chat)) return null;
    const sizes = [width, height].every((size) => Number.isInteger(size) && size > 0) ? { width, height } : {};
    const file = {
      id: randomBytes(16).toString("hex"), name, title: "", mime: MIME.test(mime) ? mime : "application/octet-stream", size: bytes.length, status: "ready", ...sizes,
      created_at: new Date().toISOString(), kind: "vm_file", turn_id: run.turn.id, origin: { source: "vm", path: name },
    };
    try {
      store.saveFile(run.chat, file, bytes);
    } catch (error) {
      this.runs.log("save_failed", { chat: run.chat, error: error.code || error.name });
      store.dropFile(run.chat, file.id);
      return null;
    }
    run.writer.arrived(file);
    run.brought = (run.brought || 0) + 1;
    run.writer.shared(file, `cloud-${run.brought}`);
    return { name, at: this.place(run, file) };
  }

  /** Never in a folder of the person's own: there it lies in the chat's, if this answer may read that. */
  place(run, file) {
    const desk = run.place.path ? (run.reading || []).find((dir) => dir === this.runs.owner(run.chat).folder) : run.folder;
    if (!desk) return "";
    try {
      this.runs.intact(run);
      const name = placeAttachment(desk, file, this.runs.store.path(run.chat, "files", file.id));
      // It is in the chat already, so the end of the answer must not offer it once more (runs.mjs collect).
      if (desk === run.folder && run.before) run.before.set(name, snapshot(desk).get(name));
      // Nor is it work of this answer, with lines to show and a button to take it back (changes.mjs).
      if (desk === run.folder) (run.placed ||= new Map()).set(name, entryOf(fs.lstatSync(path.join(desk, name))).stamp);
      return desk === run.folder ? name : `${desk}/${name}`;
    } catch (error) {
      this.runs.log("place_failed", { chat: run.chat, error: error.code || error.name });
      return "";
    }
  }
}
