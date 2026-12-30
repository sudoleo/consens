/** Turns what a provider program reports into our own events, the same for both providers. */
import { printed } from "./printed.mjs";

export const TEXT_LIMIT = 200_000;
const TOOL_TEXT = 4000;
export const TOOL_FIELD_LIMIT = 2000;

export const clip = (value, limit = TOOL_TEXT) => {
  const text = typeof value === "string" ? value : "";
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

/** The end of a command's output says how it went, so that is the part kept. */
const tail = (value) => {
  const text = typeof value === "string" ? printed(value) : "";
  return text.length > TOOL_TEXT ? `…${text.slice(-TOOL_TEXT)}` : text;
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

// Only the provider sees the reminder. Receipts, editing and retry all use
// the original text, including when a provider reads several messages at once.
// `shows`: the model has a tool that puts pictures into the chat at once.
// `tells`: it has one that says something to the person word for word (tell_tool.mjs).
export function liveInput(text, personal, shows = false, tells = false) {
  const pictures = shows ? "If asked to show pictures as you go, call `show_pictures` for the current one now and for every further one as soon as its file is there."
    : "If asked to show pictures as you go, include the current one now with ![description](path). For every subsequent requested picture, put its own ![description](path) in the visible message that opens it, BEFORE the read or any parallel command.";
  return personal ? `[The person just wrote while you work. Answer any question now${tells ? " with `tell_person`" : ""} using the facts so far, before more tools or waiting. Apply new instructions immediately and keep following them. ${pictures} Use the actual file path. If unavailable, say what is missing. Continue the task unless asked otherwise.]\n${text}` : text;
}

export class Answer {
  constructor(emit) {
    this.emit = emit;
    this.text = "";
    /** The model had ended with what stands here, so it is more than a word before a step. */
    this.ended = false;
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
    const text = this.text.trim(), { ended } = this;
    this.text = "";
    this.ended = false;
    if (text) this.emit({ k: "aside", text, ...(ended ? { ended } : {}) });
  }

  /** `name` is one of ours: command, read, write, edit, search, fetch, view, own, other. `own` is a tool of a server of the person's, with `server` and `tool` as its names. */
  tool(id, change) {
    const before = this.tools.get(id);
    if (!before) this.setAside();
    const tool = { id: clip(String(id), 100), name: "other", state: "running", ...before, ...change };
    for (const key of ["command", "path", "query", "url", "server", "tool", "input"]) if (tool[key] !== undefined) tool[key] = clip(tool[key], TOOL_FIELD_LIMIT);
    if (tool.purpose !== undefined) tool.purpose = clip(tool.purpose.replace(/\s+/g, " ").trim(), 160);
    if (tool.queries) tool.queries = tool.queries.slice(0, 20).map((query) => clip(query, 500));
    if (tool.output !== undefined) tool.output = tail(tool.output);
    this.tools.set(id, tool);
    this.emit({ k: "tool", ...tool });
  }

  /** Every step that was still running when the answer ended is closed with it. */
  settle(state) {
    for (const [id, tool] of this.tools) if (tool.state === "running") this.tool(id, { state });
  }
}
