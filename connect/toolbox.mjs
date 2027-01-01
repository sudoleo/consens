/**
 * All tools this program adds to a provider program, behind one door
 * (tools.mjs). Each part, such as helpers.mjs or projects_tool.mjs, has
 * `tools(entry)`, which describes those that an answer has right now, and
 * `call(entry, name, input, gone)`. `entry` is the open provider program
 * (runs.mjs). The names stand in policy.mjs as well.
 */
import { COORDINATING } from "./policy.mjs";
import { ToolServer } from "./tools.mjs";

/** `agy` names a server's tools to the model and shows what they are only once it looks there. With this mark it has them at once, as Claude Code and Codex do. */
const AT_ONCE = { _meta: { "antigravity/alwaysLoad": true } };

export class Toolbox {
  constructor(parts, { log = () => {}, server = new ToolServer({ log }) } = {}) {
    Object.assign(this, { parts, log, server });
  }

  tools(entry) { return this.parts.flatMap((part) => this.of(part, entry)); }

  /** A helper has those of helpers.mjs for writing to the others and nothing else (`among`). */
  of(part, entry) {
    if (entry.helps) return part.among?.(entry) || [];
    const tools = part.tools(entry);
    if (entry.confined && !entry.coordinates) return tools.filter(({ name }) => COORDINATING.includes(name) || ["delegate", "wait_for_helpers", "message_helper", "stop_helper", "review_helper", "helpers_at_work"].includes(name));
    return entry.coordinates ? tools.filter(({ name }) => COORDINATING.includes(name)) : tools;
  }

  /** What a provider program needs to reach the tools, or null: without them a chat works as before. */
  door(entry) {
    return this.open(entry, (name, input, gone) => this.parts.find((part) => this.of(part, entry).some((tool) => tool.name === name)).call(entry, name, input || {}, gone));
  }

  /** The same tools for a session that may use none of them (mend.mjs), or null. */
  shown(entry) {
    return this.open(entry, () => ({ parts: ["No tool can be used now."], failed: true }));
  }

  async open(entry, call) {
    try {
      const marked = entry.provider === "gemini" ? AT_ONCE : {};
      return await this.server.open({ tools: () => this.tools(entry).map((tool) => ({ ...tool, ...marked })), call });
    } catch (error) {
      this.log("tool_failed", { error: error.code || error.name });
      return null;
    }
  }

  close() { return this.server.close(); }
}
