import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";
import pty from "node-pty";

if (process.platform === "darwin") {
  // npm ci --ignore-scripts uses the packaged binaries without building native modules.
  fs.chmodSync(new URL(`./node_modules/node-pty/prebuilds/darwin-${process.arch}/spawn-helper`, import.meta.url), 0o755);
}

/** Type only after the actual question. No test-only input path in the installer or program. */
export function interactive(command, args, env, steps, expectedExit = 0) {
  return new Promise((resolve, reject) => {
    const child = pty.spawn(command, args, { cwd: process.cwd(), env, cols: 200, rows: 50 });
    let text = "", index = 0;
    const timer = setTimeout(() => {
      reject(new Error("installer question " + (index + 1) + " timed out: " + text));
      child.kill();
    }, 100_000);
    child.onData(chunk => {
      text += chunk;
      if (steps[index]?.[0].test(stripVTControlCharacters(text))) {
        const answer = steps[index++][1];
        child.write(answer + "\r");
      }
    });
    child.onExit(({ exitCode, signal }) => {
      clearTimeout(timer);
      // node-pty 1.1.0 leaves its Windows output worker listening on normal exit.
      // kill() would also target a PID that no longer belongs to the terminal.
      child._agent?._conoutSocketWorker?.dispose();
      if (signal || exitCode !== expectedExit || index !== steps.length) reject(new Error(`exit ${exitCode}/${signal} after ${index} questions: ${text}`));
      else resolve(text);
    });
  });
}
