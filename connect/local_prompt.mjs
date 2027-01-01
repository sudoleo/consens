import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { locked, readJson, sweep, writeJson } from "./paths.mjs";
import { lives } from "./process.mjs";

// The local worker and setup can belong to different accounts. They share
// only the process number of the helper, never the contents of the question.
export const promptFile = dir => path.join(dir, "prompt.json");

const busy = pid => pid !== null && (!Number.isSafeInteger(pid) || pid <= 0 || lives(pid));

export function prompting(dir) {
  const file = promptFile(dir);
  const pid = readJson(file);
  if (pid === null || busy(pid)) return pid !== null;
  return locked(file, () => {
    if (busy(readJson(file))) return true;
    sweep(file);
    return false;
  });
}

export async function registerPrompt(dir, pid, signal) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const file = promptFile(dir);
  for (let i = 0; i < 50 && !signal.aborted; i++) {
    if (locked(file, held => {
      if (busy(readJson(file)) || !lives(pid)) return false;
      writeJson(file, pid, held);
      return true;
    })) return () => locked(file, () => {
      if (readJson(file) === pid) sweep(file);
    });
    await sleep(20);
  }
  return null;
}
