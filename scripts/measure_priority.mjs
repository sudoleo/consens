/**
 * What "Go easy on this computer" costs and brings, measured without any AI:
 * the same piece of arithmetic and the same search through files, at each
 * priority in turn, on a quiet computer and with every core taken for a few
 * seconds per pass. docs/connect.md, "Rechner schonen", has the result.
 *
 *   node scripts/measure_priority.mjs [--rounds 10] [--levels 0,7,10] [--idle 0.8] [--long]
 *
 * `--long` times only arithmetic of a few seconds with every core taken: a system
 * may favour a program that has only just begun. It waits for a quiet moment and
 * measures nothing in a computer that is busy.
 */
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const own = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(own));
const option = (name, or) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : or);
const spin = (times) => { let x = 1; for (let i = 0; i < times; i += 1) x = (x * 1103515245 + 12345) % 2147483648; return x; };

if (process.argv[2] === "child") {
  const [, , , kind, level, size] = process.argv;
  os.setPriority(0, Number(level));
  if (kind === "taken") for (;;) spin(1e6);
  const began = process.hrtime.bigint();
  if (kind === "sums") spin(Number(size));
  else spawnSync("grep", ["-rlE", "zzz[0-9]{9}", path.join(root, "app"), path.join(root, "static", "js"), path.join(root, "connect")], { stdio: "ignore" });
  process.stdout.write(String(Number(process.hrtime.bigint() - began) / 1e6));
  process.exit();
}

const ROUNDS = Number(option("rounds", 10));
const LEVELS = option("levels", "0,7,10").split(",").map(Number);
const IDLE = Number(option("idle", 0.8));
const LONG = process.argv.includes("--long");
/** So long it waits for a quiet moment before it gives up. */
const PATIENCE = 15 * 60_000;
const rest = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const child = (kind, level) => spawn(process.execPath, [own, "child", kind, String(level), LONG ? "64000000" : "8000000"], { stdio: ["ignore", "pipe", "ignore"] });
const timed = (kind, level) => new Promise((resolve) => {
  const one = child(kind, level);
  let said = "";
  one.stdout.on("data", (part) => { said += part; });
  one.on("close", () => resolve(Number(said)));
});

const times = () => os.cpus().reduce(([idle, all], { times: t }) => [idle + t.idle, all + t.user + t.nice + t.sys + t.irq + t.idle], [0, 0]);
const since = ([i, a]) => { const [j, b] = times(); return (j - i) / (b - a); };
const seen = [];
/** Resolves in the next quiet moment: other work can leave gaps of a few seconds. */
async function quiet() {
  for (const until = Date.now() + PATIENCE; Date.now() < until;) {
    const before = times();
    await rest(500);
    if (since(before) >= IDLE) return true;
    await rest(500);
  }
  return false;
}

// Forward again nobody may, so it has to begin in front itself. Some shells put what runs in the background further back.
if (os.getPriority() > Math.min(...LEVELS)) { console.error("Start it in the foreground: it is behind other programs already."); process.exit(1); }

const kept = new Map();
/** One pass: every level once, in another order each time, so that no level always comes first. `taken`: at which priority all cores are busy meanwhile, null for none, "same" to time the person's own work beside that. */
async function pass(when, kind, taken) {
  if (!await quiet()) return false;
  const before = times();
  const found = [];
  for (const level of [...LEVELS].sort(() => Math.random() - 0.5)) {
    const held = taken === null ? [] : Array.from({ length: os.availableParallelism() }, () => child("taken", taken === "same" ? level : taken));
    if (held.length) await rest(350);
    found.push([level, await timed(kind, taken === "same" ? 0 : level)]);
    for (const one of held) one.kill("SIGKILL");
  }
  const left = since(before);
  // Somebody else began to work in the middle of it: that would be their load and not ours.
  if (taken === null && left < IDLE - 0.1) return true;
  if (taken === null) seen.push(left);
  for (const [level, ms] of found) { const name = `${when}|${kind}|${level}`; kept.set(name, [...(kept.get(name) || []), ms]); }
  return true;
}

const CASES = [["quiet", null], ["all cores taken by the person", 0], ["all cores taken by the AI, the person's work timed", "same"]].slice(LONG ? 1 : 0).flatMap(([when, taken]) => (LONG ? ["sums"] : ["sums", "files"]).map((kind) => [when, kind, taken]));
const count = ([when, kind]) => kept.get(`${when}|${kind}|${LEVELS[0]}`)?.length || 0;
await timed("files", 0);
for (;;) {
  const next = CASES.filter((one) => count(one) < ROUNDS).sort((a, b) => count(a) - count(b))[0];
  if (!next || !await pass(...next)) break;
  process.stderr.write(`${CASES.map(count).join(" ")}\n`);
}
if (CASES.some((one) => !count(one))) { console.error("The computer never came to rest."); process.exit(1); }

const at = (all, share) => { const sorted = [...all].sort((a, b) => a - b); const i = (sorted.length - 1) * share; return sorted[Math.floor(i)] + (sorted[Math.ceil(i)] - sorted[Math.floor(i)]) * (i % 1); };
console.log(`${os.cpus()[0].model}, ${os.availableParallelism()} cores, ${process.platform} ${os.release()}, ${new Date().toISOString().slice(0, 10)}, ${ROUNDS} rounds, ${seen.length ? `${Math.round(Math.min(...seen) * 100)}–${Math.round(Math.max(...seen) * 100)} % idle in the quiet passes, ` : ""}${CASES.map(count).join("/")} passes`);
for (const [name, all] of kept) {
  const [when, kind] = name.split("|");
  const base = at(kept.get(`${when}|${kind}|${LEVELS[0]}`), 0.5);
  const mid = at(all, 0.5);
  console.log(`${name.padEnd(60)} median ${mid.toFixed(0).padStart(5)} ms  quartiles ${at(all, 0.25).toFixed(0)}–${at(all, 0.75).toFixed(0)}  ×${(mid / base).toFixed(2)}`);
}
