/** Turns what a provider program reports into our own events, the same for both providers. */

export const TEXT_LIMIT = 400_000;
const TOOL_TEXT = 4000;

export const clip = (value, limit = TOOL_TEXT) => {
  const text = typeof value === "string" ? value : "";
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

export function webSources(entries) {
  const seen = new Set();
  const sources = [];
  for (const entry of entries || []) {
    let url;
    try {
      url = new URL(entry?.url);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    sources.push({ url: url.href, title: clip(entry.title || url.hostname, 300) });
    if (sources.length === 20) break;
  }
  return sources;
}

export class Answer {
  constructor(emit) {
    this.emit = emit;
    this.text = "";
    this.tools = new Map();
  }

  add(delta) {
    const room = TEXT_LIMIT - this.text.length;
    const text = String(delta || "").slice(0, Math.max(0, room));
    if (!text) return;
    this.text += text;
    this.emit({ k: "text", text });
  }

  /** A new block of text in the same answer starts a new paragraph. */
  paragraph() {
    if (this.text && !this.text.endsWith("\n")) this.add("\n\n");
  }

  /** What stood there was said before a tool ran, so the answer proper starts empty again. */
  setAside() {
    const text = this.text.trim();
    this.text = "";
    if (text) this.emit({ k: "aside", text });
  }

  tool(id, change) {
    const before = this.tools.get(id);
    if (!before) this.setAside();
    const tool = { id: clip(String(id), 100), name: "other", state: "running", title: "", detail: "", sources: [], ...before, ...change };
    tool.title = clip(tool.title, 300);
    tool.detail = clip(tool.detail);
    this.tools.set(id, tool);
    this.emit({ k: "tool", ...tool });
  }

  /** Every step that was still running when the answer ended is closed with it. */
  settle(state) {
    for (const [id, tool] of this.tools) if (tool.state === "running") this.tool(id, { state });
  }
}
