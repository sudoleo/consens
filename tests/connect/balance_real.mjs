/**
 * How well a real model chooses a plan. By hand only, for it uses the Claude
 * plan that is signed in on this computer: one short question per situation.
 *
 *   node tests/connect/balance_real.mjs           asks Claude's smallest model all of them
 *   node tests/connect/balance_real.mjs 2 5       only these
 *   node tests/connect/balance_real.mjs --print   shows the questions and asks nobody
 *
 * It reads and writes nothing of Connect. Whether a choice is good is for the
 * reader to say: `good` stands beside it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { smallest } from "../../connect/aside.mjs";
import { DECIDING, choiceRequest, readChoice } from "../../connect/balance.mjs";
import { RealClaude } from "../../connect/providers/index.mjs";
import { CASES, ZONE } from "./balance_cases.mjs";

const request = (one) => choiceRequest({ ...one, zone: ZONE, lang: "de" });

/** Asks `driver` as balancer.mjs does, a program of its own for each, and says of each what came back and how long it took. */
export async function ask(driver, models, cases, say, base = fs.mkdtempSync(path.join(os.tmpdir(), "consens-choice-"))) {
  const results = [];
  try {
    for (const [index, one] of cases.entries()) {
      const folder = path.join(base, String(index)), began = Date.now();
      for (const name of ["empty", "t"]) fs.mkdirSync(path.join(folder, name), { recursive: true, mode: 0o700 });
      let used = {};
      const session = await driver.open({
        workspace: path.join(folder, "empty"), tmp: path.join(folder, "t"), home: folder, ...smallest(driver.id || "claude", models),
        commands: false, session: "", instructions: DECIDING, review: true, once: true, search: false,
      });
      const result = await session.ask(request(one), (event) => { if (event.k === "usage") used = event; }, { begin: async () => null });
      const ms = Date.now() - began, found = result.k === "done" ? readChoice(result.text, one.able) : null;
      session.close();
      const id = found && `plan:${found.plan.id}:${found.model.id}`;
      results.push({ ms, id, wrong: one.never.includes(id) });
      say(`${one.name}\n  ${found ? `${id}, ${found.effort}: ${found.reason || "(no usable reason)"}` : `no usable answer: ${result.code || result.text}`}${one.never.includes(id) ? "\n  WRONG" : ""}\n  good: ${one.good}\n  ${ms} ms, ${used.input_tokens ?? "?"} tokens in, ${used.output_tokens ?? "?"} out\n`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
  return results;
}

async function main(args) {
  const wanted = args.filter((one) => /^\d+$/.test(one)).map(Number), cases = CASES.filter((_, index) => !wanted.length || wanted.includes(index + 1));
  if (args.includes("--print")) {
    for (const one of cases) console.log(`# ${one.name}\n\n${request(one)}\n\nGood: ${one.good}\n\n`);
    return;
  }
  const driver = new RealClaude({ paths: { settings: path.join(os.tmpdir(), "none.json") } });
  const { state, models } = await driver.look();
  if (state !== "ready") throw new Error(`Claude Code is not ready here: ${state}`);
  const results = await ask(driver, models, cases, console.log), times = results.map(({ ms }) => ms).sort((a, b) => a - b);
  console.log(`${results.length} asked, ${results.filter(({ id }) => !id).length} without a usable answer, ${results.filter(({ wrong }) => wrong).length} plainly wrong. Median ${times[Math.floor(times.length / 2)]} ms, slowest ${times.at(-1)} ms, ${times.filter((ms) => ms > 3000).length} over the 3 s they get.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await main(process.argv.slice(2));
