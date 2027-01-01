import assert from "node:assert/strict";
import { say } from "../../connect/text.mjs";

export function checkExit(error, text, expected) {
  if (expected === "interrupt") {
    assert.ok(error?.killed && (error.signal === "SIGKILL" || process.platform === "win32"), "expected a forced interruption");
    return;
  }
  if (expected === "success") return assert.ifError(error);
  assert.ok(!error?.killed && !error?.signal, text);
  assert.equal(error?.code, 1, text);
  const last = text.trim().split(/\r?\n/).at(-1);
  if (expected === "checksum") assert.match(last, /checksum|Pr.fsumme/i);
  else {
    assert.equal(expected, "invalid_code");
    assert.ok(["en", "de"].some(lang => last === say("error.invalid_code", lang)), text);
  }
}
