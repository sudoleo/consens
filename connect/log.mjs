/** Events, codes and random ids. Never a question, an answer, a name or an address. */
import fs from "node:fs";

import { privateDir } from "./paths.mjs";

const LIMIT = 1024 * 1024;

export function logger(paths) {
  privateDir(paths.home);
  return (event, data = {}) => {
    try {
      if ((fs.statSync(paths.log, { throwIfNoEntry: false })?.size || 0) > LIMIT) fs.renameSync(paths.log, `${paths.log}.1`);
      fs.appendFileSync(paths.log, `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`, { mode: 0o600 });
    } catch { /* a full disk must not end an answer */ }
  };
}
