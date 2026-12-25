/**
 * Stands between this program and the Claude Code of this computer and notes
 * when what passes, never what it says. So a measurement can tell Claude's own
 * time from ours, and `most` questions are the end, whatever a test does.
 *
 *   node timed_claude.mjs <folder with timed.json> <arguments of Claude Code>
 *
 * `limit.json` in that folder uses the plan up once, in place of the request
 * after the `after`th step from now: Claude Code itself is stopped there and
 * keeps its session, and the program hears what it says then (recorded from
 * 2.1.355, faults.mjs). `free_in`: seconds until the plan is free again.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";

const [folder, ...args] = process.argv.slice(2);
const { command, most } = JSON.parse(fs.readFileSync(path.join(folder, "timed.json"), "utf8"));
const file = path.join(folder, "timed.jsonl");
const speaks = args.includes("stream-json");
const note = (event, more = {}) => speaks && fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), pid: process.pid, event, ...more })}\n`);
const read = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return {};
  }
};

note("opened", { began: Math.round(performance.timeOrigin) });
const child = spawn(command, args, { stdio: speaks ? ["pipe", "pipe", "inherit"] : "inherit" });
child.on("exit", (code) => { note("closed"); process.exit(code ?? 1); });
/** What a used-up plan sounds like. */
const usedUp = (session, resetsAt) => [
  { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour", isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 1, resetsAt } } } },
  { type: "assistant", error: "rate_limit", is_api_error_message: true, parent_tool_use_id: null, message: { id: "limit", model: "<synthetic>", role: "assistant", stop_reason: "stop_sequence", content: [{ type: "text", text: "You've hit your session limit" }] } },
  { type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", stop_reason: "stop_sequence", api_error_status: 429, result: "You've hit your session limit", usage: { input_tokens: 0, output_tokens: 0 } },
].map((event) => ({ ...event, session_id: session }));
const wish = path.join(folder, "limit.json");

if (speaks) {
  let text = false;
  let steps = 0;
  /** From the limit on, until Claude Code has stopped, nothing it says is passed on. */
  let mute = false;
  const limited = ({ type, message, session_id: session }) => {
    if (type !== "user" || !Array.isArray(message?.content) || !message.content.some((part) => part.type === "tool_result") || !fs.existsSync(wish)) return;
    steps += 1;
    const { after, free_in: free } = JSON.parse(fs.readFileSync(wish, "utf8"));
    if (steps < after) return;
    fs.rmSync(wish);
    steps = 0;
    mute = true;
    note("limited");
    child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "limit", request: { subtype: "interrupt" } })}\n`);
    for (const event of usedUp(session, Math.ceil(Date.now() / 1000) + free)) process.stdout.write(`${JSON.stringify(event)}\n`);
  };
  process.stdin.on("end", () => child.stdin.end());
  child.stdin.on("error", () => {});
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (read(line).type === "user") {
      if (fs.readFileSync(file, "utf8").split('"event":"asked"').length > most) {
        note("refused");
        child.kill();
        return;
      }
      note("asked");
      text = false;
    }
    child.stdin.write(`${line}\n`);
  });
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const said = read(line);
    const { type, event, response, usage, subtype } = said;
    if (mute) {
      if (type === "result") mute = false;
      // Its answers to the program's own questions are none of the answer.
      if (type !== "control_response" || response?.request_id === "limit") return;
    }
    process.stdout.write(`${line}\n`);
    limited(said);
    if (type === "control_response" && response?.request_id === "account") note("ready");
    if (type === "stream_event" && event?.delta?.type === "text_delta" && !text) {
      text = true;
      note("text");
    }
    if (type === "result") note("result", { subtype, output: usage?.output_tokens });
  });
}
