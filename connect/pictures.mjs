/**
 * The tool with which the AI of a chat has a picture made or changed. The image
 * model is one of consens, paid by the day's allowance
 * (app/services/connect_images.py), so the description and the pictures given
 * along leave this computer. The person allows that by naming @Image in a
 * message, for the answer to that message alone.
 *
 * The picture comes over a request of its own beside the line, lies here with
 * the files of the chat, and consens then forgets it.
 */
import { randomBytes } from "node:crypto";

import { appName } from "./app_names.mjs";
import { MAX_FILE } from "./workspace.mjs";

/** As the image model draws them (image_generation.py SHAPES). */
const SHAPES = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"];
const DESCRIPTION_CHARS = 4000;
const MOST_GIVEN = 4;
const TAKES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
/** Longer than consens waits for the image model. */
const LONGEST = 240_000;
/** One request; consens holds its answer back for 20 seconds. */
const ONE_REQUEST = 45_000;
/** The line is being opened anew, or consens restarts. */
const AGAIN = 1000;
const NAMES_SHOWN = 20;

const REASONS = {
  not_allowed: "The person has not allowed pictures for this answer. They do so by writing @Image in a message: the description and the pictures given along then go to consens and its image provider, and it uses their daily allowance there.",
  unavailable: "Pictures cannot be made at the moment.",
  refused: "The image provider declined to make this picture under its rules for content.",
  template: "One of the files in `pictures` cannot be used: it has to be a JPEG, PNG, WebP or GIF picture.",
  busy: "The image provider has no room at the moment.",
  timeout: "The image provider did not finish in time.",
  failed: "The image provider made no picture.",
  interrupted: "The connection to consens was cut off.",
  allowance_reached: "What is left of the person's daily allowance at consens is not enough for a picture. It is full again at 00:00 UTC.",
  limit: "No more than 4 pictures per message.",
  calls: "No further attempt at a picture is possible in this message.",
  storage: "The picture could not be saved on this computer.",
  cancelled: "This was cut off.",
};
const refused = (reason) => ({ parts: [`${reason} The person sees no picture.`], failed: true });
const pause = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** Stands in the message like the models named in it (consens_helpers.mjs). */
export const picturesNote = (allowed) => (allowed ? "\n\n[Named with @: the person allows `create_image` for this answer]" : "");

/** The first words of the description: a download is found again by them. */
export function pictureName(description) {
  let name = "";
  for (const word of description.replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "").split(/\s+/).filter(Boolean).slice(0, 7)) {
    if (name.length + word.length > 48) break;
    name = `${name} ${word}`.trim();
  }
  return `${name || "Picture"}.jpg`;
}

export class Pictures {
  constructor(runs, { base, token, longest = LONGEST, again = AGAIN }) {
    Object.assign(this, { runs, base, token, longest, again });
    /** Whether the server at the other end knows how. */
    this.able = false;
  }

  /** As the menu of the message field offers it to this person. */
  get word() { return appName("@Image", this.runs.known.value.language); }

  tools() {
    if (!this.able) return [];
    return [{
      name: "create_image",
      description: [
        "Has an image model at consens make a picture from a description, or change pictures of this chat. It works only in an answer to a message in which the person wrote @Image.".replace("@Image", this.word),
        "The description and the given pictures go to consens and its image provider and use the person's daily allowance there. The image model reads nothing else of the conversation. It takes about 10 to 30 seconds; one picture per call, up to 4 per message.",
        "The app shows the picture above the text of your answer, marked as made with AI, and keeps it as a file of this chat, not in the working folder.",
      ].join("\n"),
      inputSchema: {
        type: "object", additionalProperties: false, required: ["description"],
        properties: {
          description: { type: "string", maxLength: DESCRIPTION_CHARS, description: "What the picture shows, or what changes in the given ones" },
          pictures: { type: "array", maxItems: MOST_GIVEN, items: { type: "string" }, description: "Pictures of this chat to change or to go by, by file name or id: attached by the person, or made or shown in an earlier answer. Without it: a new picture" },
          shape: { type: "string", enum: SHAPES, description: "Width to height. Without it: that of the first given picture, else 1:1" },
        },
      },
      annotations: { title: "Create a picture", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }];
  }

  async call(entry, _name, { description: given, pictures = [], shape }, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    if (!run.images) return refused(REASONS.not_allowed.replace("@Image", this.word));
    const description = typeof given === "string" ? given.trim().toWellFormed() : "";
    if (!description || description.length > DESCRIPTION_CHARS) return refused(`\`description\` has to have 1 to ${DESCRIPTION_CHARS} characters.`);
    if (shape !== undefined && !SHAPES.includes(shape)) return refused(`\`shape\` is one of ${SHAPES.join(", ")}.`);
    if (!Array.isArray(pictures) || pictures.length > MOST_GIVEN) return refused(`\`pictures\` has at most ${MOST_GIVEN}.`);
    const { files, unknown } = this.find(run, pictures);
    if (unknown !== undefined) return refused(unknown);
    run.came = true;
    run.pictures = (run.pictures || 0) + 1;
    const ref = `i${run.pictures}`;
    const show = (status, more = {}) => {
      if (run.over) return;
      run.heard = Date.now();
      run.writer.picture(ref, status, more);
    };
    show("running");
    const leaving = new AbortController();
    const leave = () => leaving.abort();
    gone.addEventListener("abort", leave, { once: true });
    run.halted.then(leave);
    const made = await this.make(run, { description, files, shape, signal: AbortSignal.any([leaving.signal, AbortSignal.timeout(this.longest)]), sized: (size) => show("running", size) });
    gone.removeEventListener("abort", leave);
    const cut = run.over || run.stopping || leaving.signal.aborted;
    const file = !cut && made.bytes ? this.keep(run, made, { ref, description }) : null;
    const code = cut ? "cancelled" : made.code || (file ? "" : "storage");
    if (code) {
      show("failed", { outcome: "failed", code });
      return refused(REASONS[code] || REASONS.failed);
    }
    run.turn.made_images = (run.turn.made_images || 0) + 1;
    show("succeeded", { width: made.width, height: made.height });
    return { parts: [`The picture is made (${made.width} × ${made.height}). The person sees it above the text of your answer; you have not seen it. As a file of this chat it is "${file.name}", id ${file.id}.`] };
  }

  /** The files of this chat that `wanted` names, by id or by name, the newest of a name. */
  find(run, wanted) {
    const own = this.runs.store.files(run.chat).filter((file) => TAKES.has(file.mime) && file.size <= MAX_FILE).reverse();
    const placed = new Map((run.turn.attachments || []).filter((file) => file.placed).map((file) => [file.placed, file.id]));
    const files = [];
    for (const name of [...new Set(wanted)]) {
      const file = own.find(({ id }) => id === name || id === placed.get(name)) || own.find((one) => one.name === name || one.origin?.path === name);
      if (!file) {
        const known = [...new Set(own.map((one) => one.name))].slice(0, NAMES_SHOWN);
        return { unknown: `This chat has no picture ${JSON.stringify(String(name).slice(0, 200))}. ${known.length ? `It has: ${known.map((one) => JSON.stringify(one)).join(", ")}.` : "It has none."}` };
      }
      files.push(file);
    }
    return { files };
  }

  /** `{ bytes, width, height }` or `{ code }`. Whatever happens, consens keeps nothing of it. */
  async make(run, { description, files, shape, signal, sized }) {
    const id = randomBytes(16).toString("hex");
    let begun = false;
    try {
      let said = await this.ask("POST", "", { json: { id, run: run.request, prompt: description, ...(shape ? { shape } : {}), templates: files.length }, signal });
      begun = true;
      for (let i = 0; i < files.length && said.state === "waiting"; i += 1) {
        said = await this.ask("PUT", `/${id}/templates/${i}`, { bytes: this.runs.store.bytes(run.chat, files[i].id), signal });
        if (said.width) sized({ width: said.width, height: said.height });
      }
      if (said.width) sized({ width: said.width, height: said.height });
      while (["working", "made"].includes(said.state)) said = await this.ask("GET", `/${id}`, { signal });
      return said.bytes ? said : { code: REASONS[said.code] ? said.code : "failed" };
    } catch (error) {
      if (!error.code) this.runs.log("picture_failed", { error: error.name });
      return { code: REASONS[error.code] ? error.code : signal.aborted ? "timeout" : "failed" };
    } finally {
      // Also ends the work where nobody waits for it any more.
      if (begun || signal.aborted) this.ask("DELETE", `/${id}`, { signal: AbortSignal.timeout(ONE_REQUEST) }).catch(() => {});
    }
  }

  /** One request to consens, asked again while the line is away: each can come twice without beginning anything twice. */
  async ask(method, address, { json, bytes, signal }) {
    for (;;) {
      let response = null;
      try {
        response = await fetch(`${this.base}/connect/images${address}`, {
          method, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(ONE_REQUEST)]),
          headers: { authorization: `Bearer ${this.token}`, ...(json ? { "content-type": "application/json" } : bytes ? { "content-type": "application/octet-stream" } : {}) },
          body: json ? JSON.stringify(json) : bytes,
        });
        if (response.status === 204) return {};
        if (response.ok) return await this.read(response);
        await response.body?.cancel();
      } catch (error) {
        if (error.code || signal.aborted) throw error;
        response = null;
      }
      if (response && ![429, 502, 503, 504].includes(response.status)) {
        throw Object.assign(new Error("picture"), { code: response.status === 404 ? "interrupted" : "failed" });
      }
      await pause(this.again, signal);
      signal.throwIfAborted();
    }
  }

  async read(response) {
    if (response.headers.get("content-type") !== "image/jpeg") return response.json();
    const [width, height] = (response.headers.get("x-image-size") || "").split("x").map(Number);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!(width > 0 && height > 0) || bytes.length > MAX_FILE || bytes.readUIntBE(0, 2) !== 0xffd8) throw Object.assign(new Error("picture"), { code: "failed" });
    return { bytes, width, height };
  }

  /** null where the disk is full or the chat is gone. */
  keep(run, { bytes, width, height }, { ref, description }) {
    const { store } = this.runs;
    if (!store.get(run.chat) || this.runs.going.has(run.chat)) return null;
    const file = {
      id: randomBytes(16).toString("hex"), name: pictureName(description), title: "", mime: "image/jpeg", size: bytes.length, status: "ready", width, height,
      created_at: new Date().toISOString(), kind: "made_image", turn_id: run.turn.id, origin: { source: "made", ref, caption: description.slice(0, 300).toWellFormed() },
    };
    try {
      store.saveFile(run.chat, file, bytes);
      return file;
    } catch (error) {
      this.runs.log("save_failed", { chat: run.chat, error: error.code || error.name });
      store.dropFile(run.chat, file.id);
      return null;
    }
  }
}
