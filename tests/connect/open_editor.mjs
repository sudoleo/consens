import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

// The process owns the handle before Connect starts and confirms the bytes
// from that same handle after the caller has received its result.
export async function editor(t, file) {
  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs"), fd = fs.openSync(process.argv[1], "r+");
    process.stdout.write("ready");
    process.stdin.once("data", () => {
      fs.writeSync(fd, "late", 0);
      fs.fsyncSync(fd);
      const bytes = Buffer.alloc(4);
      fs.readSync(fd, bytes, 0, 4, 0);
      fs.closeSync(fd);
      process.stdout.write(bytes);
      process.exitCode = 0;
    });`, file], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  assert.equal(String((await once(child.stdout, "data"))[0]), "ready");
  return async () => {
    const saved = once(child.stdout, "data"), closed = once(child, "close");
    child.stdin.end("go");
    assert.equal(String((await saved)[0]), "late");
    assert.equal((await closed)[0], 0);
  };
}
