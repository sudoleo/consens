/**
 * Node's COPYFILE_FICLONE can silently make a full copy on APFS. Ask macOS
 * directly, with paths as data on stdin so that even a large batch fits.
 * clonefile never replaces an existing destination. Every unconfirmed pair
 * must still go through an exclusive copy, including after a timeout.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";

const CLONE = `
ObjC.import('Foundation');
ObjC.bindFunction('clonefile', ['int', ['char*', 'char*', 'int']]);
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const [flags, pairs] = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  return pairs.map(([from, to]) => $.clonefile(from, to, flags)).join();
}`;

// Starting the interpreter for a few bytes takes much longer than copying them.
const MIN_BATCH = 65_536;

/** Whole project entries include links (CLONE_NOFOLLOW). Plain files must
 * have no links anywhere in the path (CLONE_NOFOLLOW_ANY). */
export async function cloned(pairs, { bytes, whole = false }) {
  if (process.platform !== "darwin" || !pairs.length || (!whole && bytes < MIN_BATCH)) return [];
  const said = await new Promise((resolve) => {
    const child = execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", CLONE],
      { timeout: 30_000, env: { LANG: "en_US.UTF-8" } }, (error, out) => resolve(error ? "" : out.trim()));
    // A missing interpreter or an early exit closes the input as well.
    child.stdin?.on("error", () => {}).end(JSON.stringify([whole ? 1 : 8, pairs]));
  });
  return said.split(",").map((code) => code === "0");
}

export const copyNew = (from, to) => fs.promises.copyFile(from, to, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);

/** Files opened together share one call, keeping each source handle open
 * until its own destination is ready. A later group gets a fresh batch. */
export function copier(check) {
  let batch;
  return async (from, to, size) => {
    if (process.platform === "darwin") {
      if (!batch) {
        const next = { pairs: [], bytes: 0 };
        next.result = Promise.resolve().then(() => {
          batch = null;
          check?.();
          return cloned(next.pairs, { bytes: next.bytes });
        });
        batch = next;
      }
      const index = batch.pairs.push([from, to]) - 1;
      batch.bytes += size;
      if ((await batch.result)[index]) return;
      check?.();
    }
    await copyNew(from, to);
  };
}
