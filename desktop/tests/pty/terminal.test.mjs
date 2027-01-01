import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";

// The outer process must finish on its own even if the terminal returns an unexpected code.
test("a failing installer still closes its terminal and reports the actual exit", async () => {
  const script = `
    import { interactive } from "./terminal.mjs";
    import assert from "node:assert/strict";
    const prompt = "process.stdin.once('data', () => process.exit(97)); console.log('Continue?')";
    await assert.rejects(interactive(process.execPath, ["-e", prompt], process.env, [[/Continue/, "yes"]]), /exit 97\\/.*after 1 questions/);
    console.log("reported");
  `;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script],
    { cwd: new URL(".", import.meta.url), timeout: 20_000 });
  assert.equal(result.stdout.trim(), "reported");
});
