/**
 * Holds the index of a folder as Git itself does while it writes there, so
 * that nobody can switch the branch or commit meanwhile.
 *
 * Git asks only whether `index.lock` is there. So ours holds a word that no
 * other program can have, which also stands in a private note from before it
 * was taken: a program that was stopped leaves a lock the next one knows for
 * sure. The number of a file would not do, for Linux gives it out again. The
 * index itself is made under a name of its own beside it.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { notesDir } from "./backups.mjs";
import { working } from "./merge_files.mjs";
import { readJson, writeJson } from "./paths.mjs";

const NOTE = /^consens-index-[0-9a-f]{16}\.json$/;
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const clear = (file) => fs.rmSync(file, { force: true, maxRetries: 3 });
/** The words of those this process holds itself: its own number says nothing about them. */
const held = new Set();

const isOurs = (lock, word) => {
  const stat = exists(lock);
  return Boolean(stat?.isFile()) && stat.size === word.length && fs.readFileSync(lock, "utf8") === word;
};

/** Gives the lock back if it is ours. The note goes last, so that whatever stops this is told to the next one. */
function release({ file, record: { git, word } }) {
  const lock = path.join(git, "index.lock"), draft = path.join(git, path.basename(file, ".json"));
  if (isOurs(lock, word)) clear(lock);
  for (const one of [`${draft}.word`, `${draft}.lock`, draft]) clear(one);
  clear(file);
}

/** Resolves to what `work(draft)` does. `draft` is a copy of the index, which takes its place once that is over, and only then. Rejects with `taken` where somebody else has the lock. */
export async function holdIndex({ git, common }, recovery, work) {
  const index = path.join(git, "index"), lock = `${index}.lock`, name = `consens-index-${randomBytes(8).toString("hex")}`, draft = path.join(git, name);
  const word = `consens ${randomBytes(16).toString("hex")}\n`, one = { file: path.join(notesDir(recovery), `${name}.json`), record: { kind: "index", git, common, word, pid: process.pid, started: Date.now() } };
  held.add(word);
  try {
    writeJson(one.file, one.record);
    const written = fs.openSync(`${draft}.word`, "wx", 0o600);
    try {
      fs.writeFileSync(written, word);
      fs.fsyncSync(written);
    } finally { fs.closeSync(written); }
    // With a second name it is there as a whole or not at all. Some disks have none.
    try { fs.linkSync(`${draft}.word`, lock); }
    catch (error) {
      try {
        if (error.code === "EEXIST") throw error;
        fs.writeFileSync(lock, word, { flag: "wx" });
      } catch (refused) { throw Object.assign(refused, { taken: refused.code === "EEXIST" }); }
    }
    fs.copyFileSync(index, draft, fs.constants.COPYFILE_EXCL);
    // Git looks into a file once more that is not older than its index.
    const { atime, mtime } = fs.statSync(index);
    fs.utimesSync(draft, atime, mtime);
    const done = await work(draft);
    fs.renameSync(draft, index);
    return done;
  } finally {
    try { release(one); } catch { /* A program on Windows can hold one of them. The next look tries again. */ }
    held.delete(word);
  }
}

/** Every lock that a stopped program left, `{file, record}`, in this repository or in any. */
export function leftLocks(recovery, common = "") {
  const notes = notesDir(recovery);
  return fs.readdirSync(notes).filter((name) => NOTE.test(name)).flatMap((name) => {
    const file = path.join(notes, name), record = readJson(file, null, { damaged: null });
    return record?.kind === "index" && (!common || record.common === common) && !held.has(record.word) && !working(record) ? [{ file, record }] : [];
  });
}

/** Gives those of a repository back. What cannot be told from somebody else's stays where it is. One whose disk is not there stays known. */
export function freeIndex(recovery, common) {
  for (const one of leftLocks(recovery, common)) if (exists(one.record.git)) release(one);
}
