/** Events, codes and random ids. Never a question, an answer, a name or an address. */
import fs from "node:fs";

import { privateDir } from "./paths.mjs";

const LIMIT = 1024 * 1024;

const ERROR_KINDS = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "AbortError", "TimeoutError", "AggregateError",
  "lock", "EDQUOT", "EACCES", "EBUSY", "EEXIST", "EIO", "EISDIR", "EMFILE", "ENOENT", "ENOSPC", "ENOTDIR", "EPERM", "EROFS",
  "EPIPE", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "ERR_STREAM_DESTROYED", "ERR_STREAM_PREMATURE_CLOSE", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", "ERR_INVALID_ARG_TYPE",
  "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED",
]);

// Even name and code can be supplied by the rejected value. Fetch wraps
// network errors in a TypeError with the useful code on its cause.
function errorKind(error, update = false) {
  try {
    if (update) {
      const message = error?.message;
      if (typeof message === "string" && /^(?:checksum|size|status [1-5][0-9]{2})$/.test(message)) return message;
    }
    for (const kind of [error?.code, error?.cause?.code, error?.name]) if (ERROR_KINDS.has(kind)) return kind;
  } catch { /* A rejection may have throwing getters. */ }
  return "Error";
}

export const updateFailure = (error) => errorKind(error, true);

// Several callers get their code from other programs. A path, an address,
// or a nested error object must never be serialized in place of a code.
function diagnostic(event, data) {
  const record = { at: new Date().toISOString(), event, ...data };
  for (const key of ["error", "code"]) {
    const value = record[key];
    if (value == null || Number.isSafeInteger(value)) continue;
    if (typeof value !== "string" || !/^(?:[a-zA-Z][a-zA-Z0-9_-]{0,79}|status [1-5][0-9]{2})$/.test(value)) record[key] = "Error";
  }
  return record;
}

export function logger(paths) {
  privateDir(paths.home);
  return (event, data = {}) => {
    try {
      if ((fs.statSync(paths.log, { throwIfNoEntry: false })?.size || 0) > LIMIT) fs.renameSync(paths.log, `${paths.log}.1`);
      fs.appendFileSync(paths.log, `${JSON.stringify(diagnostic(event, data))}\n`, { mode: 0o600 });
    } catch { /* a full disk must not end an answer */ }
  };
}

/** One broken answer must not take the others down with it. The text of an error may hold content, so only its kind is noted. */
export function survive(log) {
  for (const event of ["unhandledRejection", "uncaughtException"]) process.on(event, (error) => log("error", { error: errorKind(error) }));
}
