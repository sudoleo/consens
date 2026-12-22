/**
 * Stands between this program and the Claude Code of this computer and notes
 * when what passes, never what it says. So a measurement can tell Claude's own
 * time from ours, and `most` questions are the end, whatever a test does.
 *
 *   node timed_claude.mjs <folder with timed.json> <arguments of Claude Code>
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
if (speaks) {
  let text = false;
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
    process.stdout.write(`${line}\n`);
    const { type, event, response, usage, subtype } = read(line);
    if (type === "control_response" && response?.request_id === "account") note("ready");
    if (type === "stream_event" && event?.delta?.type === "text_delta" && !text) {
      text = true;
      note("text");
    }
    if (type === "result") note("result", { subtype, output: usage?.output_tokens });
  });
}
