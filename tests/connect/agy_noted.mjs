/**
 * Stands between this program and `agy` for gemini_trial.mjs and writes down
 * every line that passes, without addresses and keys.
 *
 *   node agy_noted.mjs <file> <agy> <arguments of agy>
 */
import fs from "node:fs";
import readline from "node:readline";
import { spawn } from "node:child_process";

const [file, command, ...args] = process.argv.slice(2);
const clean = (text) => text.replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:@]+\.[a-z]{2,}/gi, "…@…").replace(/(Bearer )[^"\\]+/g, "$1…");
const note = (entry) => fs.appendFileSync(file, `${clean(JSON.stringify({ at: Date.now(), pid: process.pid, ...entry }))}\n`);
const read = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return line;
  }
};

note({ args });
const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
child.stdin.on("error", () => {});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
for (const [name, stream] of [["in", process.stdin], ["out", child.stdout], ["err", child.stderr]]) {
  readline.createInterface({ input: stream }).on("line", (line) => note({ [name]: read(line) }));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("close", (code, signal) => {
  note({ exit: code ?? signal });
  process.exitCode = code ?? 1;
  process.stdin.destroy();
});
