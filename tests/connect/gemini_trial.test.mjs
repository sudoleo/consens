/** The trial by hand (gemini_trial.mjs) goes through all of its steps, here with the fake of `agy`. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { program } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("the trial by hand runs through, and its record names no address", posix, async (t) => {
  const fake = program(t, "agy", {
    title: "A word to keep", takes: 300, usage: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.8 }] }],
    hears: {
      "Answer only with: ok": "say `ok`", "Which word": "say `maple`", "from 1 to 500": "say `1 2 3 4 5` hang",
      "give ChatGPT": "hand over to `plan:chatgpt:gpt-test`", "verdict please": "say `{\"marks\": [], \"summary\": \"It holds.\"}`",
    },
  });
  const home = path.join(fake.dir, "home"), out = path.join(fake.dir, "out");
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.copyFileSync(fake.command, path.join(home, ".local", "bin", "agy"));
  const run = (...more) => promisify(execFile)(process.execPath, ["tests/connect/gemini_trial.mjs", "--out", out, ...more], { env: { ...process.env, HOME: home } }).catch((error) => error);

  const { stdout } = await run();
  assert.match(stdout, /\nAll right\./, stdout);
  assert.equal(stdout.match(/^- OK /gm).length, 10, stdout);
  const record = fs.readFileSync(path.join(out, "agy.jsonl"), "utf8");
  assert.match(record, /session\/prompt/);
  assert.doesNotMatch(record, /person@example\.org|Bearer [^…]/);

  const some = (await run("--only", "title")).stdout;
  assert.deepEqual(some.match(/^- (?:OK|FAILED) +\w+/gm), ["- OK     answer", "- OK     title"], some);

  fake.set({ signedOut: true });
  assert.match((await run("--look")).stdout, /FAILED: run: agy login/);
});
