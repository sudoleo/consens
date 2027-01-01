/** A prepared Git index cannot lock out editors. Keep the actual originals
 * and the previous index until both Git updates have succeeded. A stopped
 * transaction is evidence for manual recovery, never a script to replay. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import { inside, restoreName } from "./exchange.mjs";
import { identityOf } from "./identity.mjs";
import { writeJson } from "./paths.mjs";
import { parts } from "./repository.mjs";
import { contentOf, copyPlain, openNoLinks } from "./workspace.mjs";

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

export function records(raw, project) {
  const result = [], items = parts(raw);
  for (let i = 0; i < items.length; i += 2) {
    const [before, after, blob] = items[i].slice(1).split(" "), name = items[i + 1];
    if (!name || name.includes("\ufffd") || name.split("/").some(part => !part || /^\.{1,2}$|^\.git$/i.test(part) || (path.sep === "\\" && /[\\:]/.test(part)))) throw problem("merge_unable");
    if (![before, after].every(mode => ["100644", "100755", "000000"].includes(mode))) throw problem("merge_structure", name);
    result.push({ name, blob: before === "000000" ? "" : blob, put: after !== "000000", slot: String(result.length) });
  }
  // Turning a file into a folder can be done by moving the file first.
  // The other direction would displace an entire, possibly non-empty tree.
  const puts = new Set(result.filter(row => row.put).map(row => row.name));
  const removed = new Set(result.filter(row => !row.put).map(row => row.name.normalize("NFC").toLowerCase()));
  for (const { name, put } of result) {
    if (put && removed.has(name.normalize("NFC").toLowerCase()) && (!project || exists(path.join(project, native(name))))) throw problem("merge_structure");
    for (let parent = path.posix.dirname(name); parent !== "."; parent = path.posix.dirname(parent)) {
      if (puts.has(parent)) throw problem("merge_structure");
    }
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

  async prepare(ask, head, next, recovery) {
    if (fs.statSync(this.project).dev !== fs.statSync(this.common).dev) throw problem("merge_volume");
    fs.mkdirSync(this.dir, { mode: 0o700 });
    // Test exclusive publication before making changes. The same file
    // publishes the recovery location only once the plan is durable.
    const marker = path.join(this.dir, "consens-merge");
    fs.writeFileSync(marker, path.basename(this.dir), { flag: "wx", mode: 0o600 });
    sync(marker);
    try { fs.linkSync(marker, marker + ".link"); }
    catch { throw problem("merge_volume"); }
    fs.unlinkSync(marker + ".link");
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
    if (recovery) this.register(recovery);
    fs.linkSync(marker, this.marker);
    this.owned = true;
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

  // Only the private account can make an entry eligible for space release.
  // Never discover deletion targets by searching an arbitrary repository.
  register(root) {
    const slot = fs.mkdtempSync(path.join(root, "merge-"));
    writeJson(path.join(slot, "origin.json"), { folder: this.dir, made: identityOf(this.dir), saved: Date.now() });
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
    if (committed) {
      const file = path.join(this.dir, "complete");
      fs.writeFileSync(file, JSON.stringify({ saved: Date.now(), plan: contentOf(this.dir, "plan.json") }), { flag: "wx", mode: 0o600 });
      sync(file);
      syncDir(this.dir);
    }
    if (fs.readFileSync(this.marker, "utf8") !== path.basename(this.dir)) throw problem("merge_recover");
    fs.unlinkSync(this.marker);
    fs.unlinkSync(path.join(this.dir, "consens-merge"));
    syncDir(this.common);
  }
}
