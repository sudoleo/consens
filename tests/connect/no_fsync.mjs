/**
 * Preloaded by `npm run test:connect`: the program's writes do not wait for
 * the disk. The tests end processes, never the computer, and what a process
 * wrote outlives it without fsync. On a Mac one fsync takes milliseconds and
 * all processes queue for it, which made the suite several times as slow.
 *
 * A proxy around the tests goes as well: with one the program reads no pages
 * (guard.mjs `ownProxy`), and what the tests expect would depend on the shell.
 */
import fs from "node:fs";

fs.fsyncSync = () => {};
for (const name of Object.keys(process.env)) if (/^(https?|all|no)_proxy$/i.test(name)) delete process.env[name];
