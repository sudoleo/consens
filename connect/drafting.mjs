/**
 * The step a model has begun to write down and has not finished: a file of a
 * few hundred lines takes a minute until the call around it is whole, and only
 * then do the provider programs report it. What is read here of the pieces is
 * the kind of step, the file and how many lines of it stand. The text itself
 * goes nowhere.
 */
const PAUSE = 900;
const LINE_KEPT = 400;
const HEAD_KEPT = 4000;
const CODE_TOOLS = { apply_patch: "edit", exec_command: "command", write_stdin: "command", view_image: "view" };

export class Drafts {
  constructor({ emit, shown = (file) => file, clock = Date.now }) {
    Object.assign(this, { emit, shown, clock });
    this.open = new Map();
    this.count = 0;
  }

  /**
   * `kind`: "json" (Claude Code's arguments), "code" (Codex writes a program
   * that calls its tools) or "patch" (a patch as it is, without escapes).
   */
  begin(id, kind, name = "") {
    // A provider counts its calls anew in every step.
    this.count += 1;
    this.open.set(id, { id: this.count, kind, name, path: "", lines: 0, head: "", line: "", escaped: false, saidAt: 0, said: "" });
    this.tell(this.open.get(id));
  }

  add(id, piece) {
    const draft = this.open.get(id);
    if (!draft || typeof piece !== "string") return;
    if (draft.head.length < HEAD_KEPT) {
      draft.head = (draft.head + piece).slice(0, HEAD_KEPT);
      this.name(draft);
    }
    for (const letter of piece) this.read(draft, letter);
    this.tell(draft);
  }

  end(id) {
    this.open.delete(id);
  }

  name(draft) {
    if (draft.kind === "json" && !draft.path) {
      const [, path] = /"file_path"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(draft.head) || [];
      if (path) draft.path = JSON.parse(path);
    }
    if (draft.kind === "code" && !draft.name) {
      for (const [, called] of draft.head.matchAll(/\btools\.(\w+)/g)) draft.name ||= CODE_TOOLS[called] || "";
    }
  }

  /** Line by line, with "\n" inside a string for a line break as well. A line only counts once the next one begins. */
  read(draft, letter) {
    let break_ = letter === "\n";
    let said = letter;
    if (draft.kind !== "patch") {
      if (draft.escaped) {
        draft.escaped = false;
        break_ ||= letter === "n";
      } else if (letter === "\\") {
        draft.escaped = true;
        return;
      }
    }
    if (break_) {
      this.line(draft, draft.line);
      draft.line = "";
      said = "";
    }
    if (draft.line.length < LINE_KEPT) draft.line += said;
  }

  line(draft, text) {
    if (draft.kind === "json") {
      if (draft.name === "write") draft.lines += 1;
      return;
    }
    const [, way, file] = /^\*\*\* (Add|Update) File: (.+)$/.exec(text) || [];
    if (file) Object.assign(draft, { name: way === "Add" ? "write" : "edit", path: file.trim(), lines: 0 });
    else if (draft.path && text.startsWith("+")) draft.lines += 1;
  }

  tell(draft) {
    if (!draft.name) return;
    const what = `${draft.name}\n${draft.path}`;
    const now = this.clock();
    if (draft.said === `${what}\n${draft.lines}`) return;
    if (draft.said.startsWith(`${what}\n`) && now - draft.saidAt < PAUSE) return;
    draft.said = `${what}\n${draft.lines}`;
    draft.saidAt = now;
    this.emit({ k: "drafting", id: draft.id, name: draft.name, ...(draft.path ? { path: this.shown(draft.path) } : {}), ...(draft.lines ? { lines: draft.lines } : {}) });
  }
}

/**
 * Codex passes the pieces of a call on to nobody, but writes every one of them
 * to its log (measured with 0.179.0). The log goes to this program alone. If a
 * later version writes it differently, the live line says less and nothing else
 * changes.
 */
export const CODEX_LOG = "error,codex_api::sse::responses=trace";
const PIECE = /SSE event: (\{"type":"response\.(?:custom_tool_call_input\.delta|function_call_arguments\.delta|output_item\.added|output_item\.done)".*\})\s*$/;

/** One line of that log: `null` if it is none of it, else what it says, if anything. */
export function codexPiece(line) {
  if (!line.includes("codex_api::sse::responses")) return null;
  const [, text] = PIECE.exec(line) || [];
  if (!text) return {};
  let event;
  try {
    event = JSON.parse(text);
  } catch {
    return {};
  }
  const { type, item = {} } = event;
  if (type.endsWith(".delta")) return { add: String(event.item_id || ""), piece: event.delta };
  if (!["custom_tool_call", "function_call"].includes(item.type) || !item.id) return {};
  if (type.endsWith(".done")) return { end: item.id };
  const kind = item.type === "function_call" ? "json" : item.name === "apply_patch" ? "patch" : "code";
  return { begin: item.id, kind, name: CODE_TOOLS[item.name] || "" };
}
