import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { locked, readJson, sweep, writeJson } from "./paths.mjs";
import { lives } from "./process.mjs";

// The local worker and setup can belong to different accounts. They share
// a process number. Positive means a private window, negative a computer
// action. Both reserve the same desktop, including between native calls.
export const promptFile = dir => path.join(dir, "prompt.json");

const busy = pid => pid !== null && (!Number.isSafeInteger(pid) || pid === 0 || lives(Math.abs(pid)));

export function prompting(dir) {
  const file = promptFile(dir);
  const pid = readJson(file);
  if (pid === null || pid === -process.pid) return false;
  if (busy(pid)) return true;
  return locked(file, () => {
    if (busy(readJson(file))) return true;
    sweep(file);
    return false;
  });
}

const users = new Map();

// A turn makes several calls and may overlap a call still unwinding on abort.
export function registerUse(dir) {
  const file = promptFile(dir);
  const mine = -process.pid;
  if (!users.has(file) && !locked(file, held => {
    if (busy(readJson(file))) return false;
    writeJson(file, mine, held);
    return true;
  })) return null;
  users.set(file, (users.get(file) || 0) + 1);
  return () => {
    if (users.get(file) > 1) return users.set(file, users.get(file) - 1);
    users.delete(file);
    locked(file, () => {
      if (readJson(file) === mine) sweep(file);
    });
  };
}

export async function registerPrompt(dir, pid, signal) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const file = promptFile(dir);
  for (let i = 0; i < 50 && !signal.aborted; i++) {
    const acquired = locked(file, held => {
      const owner = readJson(file);
      if (owner < 0 && busy(owner)) return null;
      if (busy(owner) || !lives(pid)) return false;
      writeJson(file, pid, held);
      return true;
    });
    if (acquired === null) return null;
    if (acquired) return () => locked(file, () => {
      if (readJson(file) === pid) sweep(file);
    });
    await sleep(20);
  }
  return null;
}
