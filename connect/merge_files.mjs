/** A prepared Git index cannot lock out editors. Keep the actual originals
 * and the previous index until both Git updates have succeeded. A stopped
 * transaction is evidence for manual recovery, never a script to replay. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { inside, restoreName } from "./exchange.mjs";
import { COMMIT, parts } from "./repository.mjs";
import { contentOf, copyPlain, openNoLinks, readPlain, retiredBefore } from "./workspace.mjs";

const problem = (code, name) => Object.assign(new Error(code), { code, files: name ? [name] : [] });
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const sync = file => {
  // FlushFileBuffers needs write access even if all writes have completed.
  const fd = fs.openSync(file, process.platform === "win32" ? "r+" : "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};
const syncDir = dir => {
  if (process.platform !== "win32") sync(dir);
};
const native = name => name.split("/").join(path.sep);

function version(root, file, blob = "") {
  const handle = openNoLinks(root, file, fs.constants.O_RDONLY);
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.nlink !== 1) throw problem("merge_open", file);
    const hash = createHash("sha256");
    const git = blob && createHash(blob.length === 64 ? "sha256" : "sha1").update("blob " + stat.size + "\0");
    const block = Buffer.allocUnsafe(Math.min(128 * 1024, stat.size + 1));
    let total = 0;
    for (let got; (got = fs.readSync(handle, block)) > 0;) {
      const part = block.subarray(0, got);
      hash.update(part);
      if (git) git.update(part);
      if ((total += got) > stat.size) throw problem("merge_open", file);
    }
    if (total !== stat.size) throw problem("merge_open", file);
    return { sum: hash.digest("hex") + ":" + (stat.mode & 0o777), stored: git && git.digest("hex") === blob };
  } finally { fs.closeSync(handle); }
}

export function records(raw) {
  const result = [], items = parts(raw);
  for (let i = 0; i < items.length; i += 2) {
    const [before, after, blob] = items[i].slice(1).split(" "), name = items[i + 1];
    if (!name || name.includes("\ufffd") || name.split("/").some(part => !part || /^\.{1,2}$|^\.git$/i.test(part) || (path.sep === "\\" && /[\\:]/.test(part)))) throw problem("merge_unable");
    if (![before, after].every(mode => ["100644", "100755", "000000"].includes(mode))) throw problem("merge_open", name);
    result.push({ name, blob: before === "000000" ? "" : blob, put: after !== "000000", slot: String(result.length) });
  }
  return result;
}

export class MergeFiles {
  constructor(project, git, rows, common = git) {
    this.project = project;
    this.git = git;
    this.rows = rows;
    // Removing a linked worktree also removes its private Git directory.
    this.common = common;
    this.marker = path.join(common, "consens-merge");
    this.dir = path.join(common, "consens-saved-" + randomBytes(8).toString("hex"));
    this.stage = path.join(this.dir, "new");
    this.old = path.join(this.dir, "old");
    this.original = path.join(this.dir, "original");
    this.undo = path.join(this.dir, "undo");
    this.index = path.join(git, "index");
    if (exists(this.marker)) throw problem("merge_recover");
  }

  async capture() {
    for (const [i, row] of this.rows.entries()) {
      if (row.blob) {
        try {
          const value = version(this.project, native(row.name), row.blob);
          row.before = value.sum;
          row.stored = value.stored;
        } catch { throw problem("merge_open", row.name); }
      }
      if (i % 64 === 63) await setImmediate();
    }
  }

  async prepare(ask, head, next) {
    if (fs.statSync(this.project).dev !== fs.statSync(this.common).dev) throw problem("merge_volume");
    // Windows can refuse to rename a directory containing an open file.
    // Publish the location first so even an interrupted move is discoverable.
    fs.writeFileSync(this.marker, path.basename(this.dir), { flag: "wx", mode: 0o600 });
    sync(this.marker);
    fs.mkdirSync(this.dir, { mode: 0o700 });
    this.owned = true;
    // Test with our own files. A probe must never be another name for an
    // editor's file, even for an instant before an unexpected exit.
    const probe = path.join(this.dir, "probe");
    fs.writeFileSync(probe, "", { flag: "wx" });
    try { fs.linkSync(probe, probe + ".link"); }
    catch { throw problem("merge_volume"); }
    fs.unlinkSync(probe + ".link");
    fs.unlinkSync(probe);
    for (const dir of [this.stage, this.old, this.undo]) fs.mkdirSync(dir, { mode: 0o700 });
    const index = path.join(this.dir, "index.before");
    fs.copyFileSync(this.index, index, fs.constants.COPYFILE_EXCL);
    sync(index);
    this.before = contentOf(this.dir, "index.before");
    // No -u: Git never installs or removes a file in the project.
    await ask("read-tree", "-i", "-m", head, next);
    const names = this.rows.filter(row => row.put).map(row => row.name);
    if (names.length) {
      const prefix = this.stage.split(path.sep).join("/") + "/";
      await ask("checkout-index", "--prefix=" + prefix, "-z", "--stdin", Buffer.from(names.join("\0") + "\0"));
    }
    this.after = contentOf(this.git, "index.lock");
    // A Git blob can differ from its checkout. Make those bytes durable
    // before renaming anything, even if the directory update never lands.
    fs.mkdirSync(this.original, { mode: 0o700 });
    for (const [i, row] of this.rows.entries()) {
      if (row.before && !row.stored) {
        const saved = path.join(this.original, row.slot);
        await copyPlain(this.project, native(row.name), saved, Infinity);
        if (contentOf(this.original, row.slot) !== row.before.split(":")[0]) throw problem("merge_open", row.name);
        sync(saved);
      }
      if (row.put) row.after = version(this.stage, native(row.name)).sum;
      if (i % 64 === 63) await setImmediate();
    }
    const plan = path.join(this.dir, "plan.json");
    fs.writeFileSync(plan, JSON.stringify({ head, next, project: this.project, git: this.git, before: this.before, after: this.after, files: this.rows }), { flag: "wx", mode: 0o600 });
    sync(plan);
    syncDir(this.original);
    syncDir(this.dir);
    syncDir(this.common);
  }

  async install() {
    for (const [i, row] of this.rows.entries()) {
      const file = native(row.name), saved = path.join(this.old, row.slot);
      try {
        inside(this.project, path.dirname(file), at => {
          const target = at(path.basename(file));
          if (row.before) {
            if (exists(saved)) throw problem("merge_recover");
            fs.renameSync(target, saved);
            row.moved = true;
            if (version(this.old, row.slot).sum !== row.before) throw problem("merge_open", row.name);
          }
          if (row.put) {
            const source = path.join(this.stage, file);
            fs.linkSync(source, target);
            row.installed = true;
            fs.unlinkSync(source);
          }
        }, !row.before);
      } catch (error) {
        if (error.code === "merge_recover") throw error;
        throw problem("merge_open", row.name);
      }
      if (i % 64 === 63) await setImmediate();
    }
    syncDir(this.old);
    for (const [i, row] of this.rows.entries()) {
      if (i % 64 === 63) await setImmediate();
      if (row.moved && version(this.old, row.slot).sum !== row.before) throw problem("merge_open", row.name);
    }
  }

  // Capture before inspecting, including while rolling back. A newer save at
  // either name must survive, even when it is a prefix of our planned result.
  restore(row) {
    const file = native(row.name), saved = path.join(this.old, row.slot);
    inside(this.project, path.dirname(file), at => {
      const target = at(path.basename(file));
      if (row.installed && exists(target)) {
        const kept = path.join(this.undo, row.slot);
        fs.renameSync(target, kept);
        if (version(this.undo, row.slot).sum !== row.after) {
          restoreName(kept, target);
          throw problem("merge_recover");
        }
      }
      if (row.moved) {
        restoreName(saved, target);
      }
    });
  }

  restoreIndex() {
    if (!this.after || contentOf(this.git, "index") === this.before) return;
    const lock = this.index + ".lock", saved = path.join(this.dir, "index.after");
    fs.copyFileSync(path.join(this.dir, "index.before"), lock, fs.constants.COPYFILE_EXCL);
    try {
      if (contentOf(this.git, "index") !== this.after || contentOf(this.git, "index.lock") !== this.before) throw problem("merge_recover");
      fs.renameSync(this.index, saved);
      if (contentOf(this.dir, "index.after") !== this.after) {
        fs.linkSync(saved, this.index);
        throw problem("merge_recover");
      }
      fs.linkSync(lock, this.index);
    } finally { fs.unlinkSync(lock); }
  }

  async finish(committed) {
    if (!this.owned) return;

    if (!committed) {
      let failed = false;
      for (const [i, row] of this.rows.slice().reverse().entries()) {
        if (i % 64 === 63) await setImmediate();
        if (!row.moved && !row.installed) continue;
        try { this.restore(row); } catch { failed = true; }
      }
      try { this.restoreIndex(); } catch { failed = true; }
      if (failed) throw problem("merge_recover");
    }
    if (!this.rows.some(row => row.moved || row.installed)) {
      // Only remove an empty probe area. Keep an interrupted checkout.
      const probe = path.join(this.dir, "probe");
      if (exists(probe)?.isFile() && !exists(probe + ".link") && exists(probe).size === 0) fs.unlinkSync(probe);
      try { fs.rmdirSync(this.dir); } catch { /* incomplete preparation */ }
    } else if (committed) {
      const file = path.join(this.dir, "complete");
      fs.writeFileSync(file, JSON.stringify({ saved: Date.now(), plan: contentOf(this.dir, "plan.json") }), { flag: "wx", mode: 0o600 });
      sync(file);
      syncDir(this.dir);
    }
    if (fs.readFileSync(this.marker, "utf8") !== path.basename(this.dir)) throw problem("merge_recover");
    fs.unlinkSync(this.marker);
    syncDir(this.common);
  }
}

// A checkout with uniform CRLF has a reversible representation in Git.
// Mixed endings, filters and large conversions need individual review.
function inGit(old, row) {
  const value = version(old, row.slot, row.blob);
  if (value.sum !== row.before) return false;
  if (value.stored) return true;
  const bytes = readPlain(old, row.slot, 10 * 1024 * 1024)?.bytes;
  if (!bytes || bytes.includes(0)) return false;
  const text = bytes.toString("latin1"), normal = text.replaceAll("\r\n", "\n");
  if (normal.includes("\r") || normal.replaceAll("\n", "\r\n") !== text) return false;
  return createHash(row.blob.length === 64 ? "sha256" : "sha1")
    .update("blob " + normal.length + "\0").update(normal, "latin1").digest("hex") === row.blob;
}

// No path supplied by a plan is ever used for cleanup. Only the numbered
// originals, their duplicates, our metadata and empty directories qualify.
async function retire(dir, ask, before) {
  const read = name => readPlain(dir, name, 32 * 1024 * 1024)?.bytes;
  const complete = read("complete"), receipt = JSON.parse(complete);
  if (!(Number.isSafeInteger(receipt.saved) && receipt.saved > 0 && receipt.saved < before)) return;
  const raw = read("plan.json");
  if (createHash("sha256").update(raw).digest("hex") !== receipt.plan) return;
  const plan = JSON.parse(raw);
  if (!COMMIT.test(plan.head) || !COMMIT.test(plan.next) || contentOf(dir, "index.before") !== plan.before) return;
  await ask("merge-base", "--is-ancestor", plan.head, "HEAD");
  const rows = plan.files.filter(row => row.before);
  if (rows.some(row => !COMMIT.test(row.blob)) || plan.files.some((row, i) => row.slot !== String(i))) return;
  if (rows.length) {
    const input = Buffer.from(rows.map(row => row.blob + "\n").join(""));
    const blobs = (await ask("cat-file", "--batch-check=%(objectname) %(objecttype)", input)).trim().split("\n");
    if (rows.some((row, i) => blobs[i] !== row.blob + " blob")) return;
  }
  const old = path.join(dir, "old"), copy = path.join(dir, "original");
  const deletions = [], folders = [];
  const allowed = new Set(["index.before", "plan.json", "complete"]);
  for (const row of rows) {
    allowed.add(path.join("old", row.slot));
    if (!row.stored) allowed.add(path.join("original", row.slot));
  }
  const todo = [dir];
  while (todo.length) {
    const here = todo.pop();
    if (fs.realpathSync(here) !== here) return;
    folders.push(here);
    for (const entry of await fs.promises.readdir(here, { withFileTypes: true })) {
      const file = path.join(here, entry.name), relative = path.relative(dir, file);
      if (entry.isDirectory() && (["old", "new", "original", "undo"].includes(relative) || relative.startsWith("new" + path.sep))) todo.push(file);
      else if (!entry.isFile() || !allowed.delete(relative)) return;
    }
  }
  if (allowed.size) return;
  for (const [i, row] of rows.entries()) {
    if (i % 32 === 0) await setImmediate();
    if (!inGit(old, row)) return;
    deletions.push([old, row.slot, row.before.split(":")[0]]);
    if (!row.stored) {
      const sum = row.before.split(":")[0];
      if (version(copy, row.slot).sum.split(":")[0] !== sum) return;
      deletions.push([copy, row.slot, sum]);
    }
  }
  deletions.push([dir, "index.before", plan.before], [dir, "plan.json", receipt.plan],
    [dir, "complete", createHash("sha256").update(complete).digest("hex")]);
  for (const [i, [folder, name, sum]] of deletions.entries()) {
    if (i % 32 === 0) await setImmediate();
    if (fs.realpathSync(folder) !== folder || version(folder, name).sum.split(":")[0] !== sum) return;
    fs.unlinkSync(path.join(folder, name));
  }
  for (const folder of folders.reverse()) fs.rmdirSync(folder);
}

export async function collectMerges(common, ask) {
  const before = retiredBefore();
  if (exists(path.join(common, "consens-merge"))) return;
  for (const name of await fs.promises.readdir(common)) {
    if (!/^consens-saved-[0-9a-f]{16}$/.test(name)) continue;
    const dir = path.join(common, name);
    try {
      if (fs.realpathSync(dir) === dir) await retire(dir, ask, before);
    } catch { /* Missing evidence leaves the archive for manual review. */ }
  }
}
