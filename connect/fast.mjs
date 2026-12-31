/**
 * "Fast answers from ChatGPT" (docs/connect.md, "Schnelle Antworten von ChatGPT"):
 * OpenAI answers sooner and most models use up the plan faster for it. The
 * person's own choice for this computer, off until they make it. Kept here, so
 * it is the same for every chat and device.
 */
import { readJson, writeJson } from "./paths.mjs";

export class Fast {
  constructor({ file }) {
    this.file = file;
    this.on = readJson(file, null, { damaged: null })?.on === true;
  }

  /** Throws where it cannot be written down: a choice that is gone after the next start was none. */
  set(on) {
    writeJson(this.file, { on });
    this.on = on;
  }
}
