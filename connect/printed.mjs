/**
 * What a command prints while it still runs. A test suite or a build takes
 * minutes, and the provider program tells its output as a whole only at the
 * end. The page gets the last lines meanwhile, every now and then; nothing of
 * it is kept, for the end replaces it.
 */
const PAUSE = 1500;
export const SHOWN = 2000;
const KEPT = 4 * SHOWN;
const COLOURS = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Output as it would stand in a window: without the marks for colours, and of a line that was drawn over again only the last state. */
export function printed(text) {
  if (!/[\x1b\r]/.test(text)) return text;
  return text.replace(COLOURS, "").split("\n").map((line) => {
    const whole = line.endsWith("\r") ? line.slice(0, -1) : line;
    return whole.slice(whole.lastIndexOf("\r") + 1);
  }).join("\n");
}

export class Printing {
  /** `runs` says whether a command is one the page has a running step for. */
  constructor({ emit, runs = () => true, pause = PAUSE }) {
    Object.assign(this, { emit, runs, pause, open: new Map() });
  }

  add(id, piece) {
    if (typeof id !== "string" || typeof piece !== "string" || !piece) return;
    let one = this.open.get(id);
    if (!one) this.open.set(id, one = { text: "", cut: false, timer: null });
    one.text += piece;
    if (one.text.length > KEPT) Object.assign(one, { text: one.text.slice(-KEPT), cut: true });
    one.timer ??= setTimeout(() => {
      one.timer = null;
      if (!this.runs(id)) return;
      const text = printed(one.text);
      const last = text.slice(-SHOWN);
      const cut = one.cut || last.length < text.length;
      // A line of which only the end is left says little.
      this.emit({ k: "printed", id, text: cut ? last.slice(last.indexOf("\n") + 1) : last, cut });
    }, this.pause).unref();
  }

  end(id) {
    clearTimeout(this.open.get(id)?.timer);
    this.open.delete(id);
  }

  close() {
    for (const id of [...this.open.keys()]) this.end(id);
  }
}
