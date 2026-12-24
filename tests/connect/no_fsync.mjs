/**
 * Preloaded by `npm run test:connect`: the program's writes do not wait for
 * the disk. The tests end processes, never the computer, and what a process
 * wrote outlives it without fsync. On a Mac one fsync takes milliseconds and
 * all processes queue for it, which made the suite several times as slow.
 */
import fs from "node:fs";

fs.fsyncSync = () => {};
