/**
 * Whether the AI may see and use this computer itself (computer_tool.mjs): the
 * person's own choice for this computer. Nobody has made it at first, and then
 * the first chat that wants to asks them, also with Full auto and with the
 * whole computer. Kept here, so it is the same for every chat and device.
 */
import { readJson, writeJson } from "./paths.mjs";

export class ComputerLeave {
  constructor({ file }) {
    this.file = file;
    const { on } = readJson(file, null, { damaged: null }) || {};
    /** null: not decided yet. */
    this.on = typeof on === "boolean" ? on : null;
  }

  /** Throws where it cannot be written down: a choice that is gone after the next start was none. */
  set(on) {
    writeJson(this.file, { on });
    this.on = on;
  }
}
