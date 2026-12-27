/** What a program that dies right after any one change on the disk leaves behind. */
import fs from "node:fs";
import path from "node:path";

import { tempDir } from "./helpers.mjs";

/** Keeps a copy of `home` after each change on the disk, with what `note` says at that moment. */
export function afterEachChange(t, home, note) {
  const real = { ...fs };
  const copies = [];
  // The program recreates its own tmp on start: a directory on Windows, a link elsewhere.
  const tmp = path.join(home, "tmp");
  let quiet = false;
  const names = ["writeFileSync", "appendFileSync", "copyFileSync", "renameSync", "mkdirSync", "rmSync", "openSync"];
  for (const name of names) {
    fs[name] = (...args) => {
      const done = real[name](...args);
      // These two change all the time and always in the same way.
      const usual = copies.length > 30 && /(status|usage)\.json/.test(String(args[0]));
      if (!quiet && !usual && (name !== "openSync" || /^[wa]/.test(args[1] || "r"))) {
        quiet = true;
        const dir = path.join(tempDir(), "home");
        real.cpSync(home, dir, { recursive: true, verbatimSymlinks: true, filter: (file) => file !== tmp });
        // The program that starts on it is this very process, which takes a file under its own number for one still being written.
        for (const name of real.readdirSync(dir, { recursive: true })) if (/\.\d+\.[0-9a-f]{8}$/.test(name)) real.renameSync(path.join(dir, name), path.join(dir, name.replace(/\d+(?=\.[0-9a-f]{8}$)/, "99999999")));
        copies.push({ dir, after: `${name} ${String(args[0]).slice(-60)}`, known: note() });
        quiet = false;
      }
      return done;
    };
  }
  const back = () => { for (const name of names) fs[name] = real[name]; };
  t.after(back);
  return { copies, back };
}
