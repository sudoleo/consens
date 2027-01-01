/** The browser sees counts, never paths. Only one review per approved
 * browser is valid, in this process and for this account alone. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { identityOf, sameFolder } from "./identity.mjs";
import { readJson } from "./paths.mjs";
import { fingerprint, treeState } from "./project.mjs";
import { contentOf, openWorkspace } from "./workspace.mjs";

const unchanged = (dir, made) => fs.realpathSync(dir) === dir && sameFolder(made, identityOf(dir));
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const fileId = stat => stat.dev + ":" + stat.ino;
const counts = { copy: "copies", unfinished: "copies", draft: "versions", exchange: "versions", merge: "merges" };

async function inventory(copies) {
  const root = copies.recovery(), groups = [], links = new Map();
  const info = { bytes: 0, copies: 0, rests: 0, versions: 0, merges: 0, first: 0, last: 0, incomplete: false };
  for (const name of fs.readdirSync(root).sort()) {
    const kind = /^(copy|exchange|unfinished|draft|merge)-[a-zA-Z0-9]{6}$/.exec(name)?.[1];
    if (!kind) continue;
    const slot = path.join(root, name);
    try {
      if (fs.realpathSync(slot) !== slot || !fs.lstatSync(slot).isDirectory()) throw new Error();
      const parts = [], shared = [];
      const stamp = (name, stat, target) => {
        if (stat.isFile() && stat.ino && stat.nlink > 1n) {
          shared.push({ id: fileId(stat), time: String(stat.ctimeNs), names: Number(stat.nlink), size: Number(stat.size) });
        }
        return fingerprint(name, stat, target);
      };
      const add = async (dir, made = identityOf(dir)) => {
        if (!unchanged(dir, made)) throw new Error();
        const { tree, bytes } = await treeState(dir, [""], new Set(), null, { stamp });
        if (!unchanged(dir, made)) throw new Error();
        parts.push({ dir, made, tree, bytes });
        return tree;
      };
      const record = key => {
        const file = path.join(slot, key + ".json");
        if (!fs.lstatSync(file).isFile()) throw new Error();
        return readJson(file);
      };
      let saved = fs.statSync(slot).birthtimeMs;
      if (kind === "copy") {
        const { id, made, backup, saved: at } = record("record");
        // Until this record is gone a restart can still restore the copy.
        if (exists(copies.path(id))) continue;
        if (!unchanged(path.join(slot, "files"), made)) throw new Error();
        if (backup?.folder && exists(backup.folder)) {
          if (!openWorkspace(copies.files, backup.folder, backup.made)
            || await add(backup.folder, backup.made) !== backup.tree) throw new Error();
        }
        saved = at;
      } else if (kind === "merge") {
        const link = record("origin");
        const dir = link.folder;
        if (!/^consens-saved-[0-9a-f]{16}$/.test(path.basename(dir)) || !unchanged(dir, link.made)
          || exists(path.join(path.dirname(dir), "consens-merge")) || !exists(path.join(dir, "complete"))) throw new Error();
        await add(dir, link.made);
        saved = link.saved;
      } else if (kind !== "unfinished") {
        saved = record("name").saved;
        if (!exists(path.join(slot, "saved"))) continue;
      } else if (!exists(path.join(slot, "files"))) continue;
      if (!Number.isFinite(saved) || saved <= 0) throw new Error();
      await add(slot);
      groups.push(parts);
      info[counts[kind]]++;
      if (kind === "copy" && parts.length > 1) info.rests++;
      for (const part of parts) info.bytes += part.bytes;
      // Only the last name frees any data. Keep every name until the
      // person confirms, even when a package also exists in the project.
      for (const link of shared) {
        if (!links.has(link.id)) links.set(link.id, { ...link, count: 0 });
        const item = links.get(link.id);
        if (++item.count !== item.names) info.bytes -= link.size;
      }
      info.first = Math.min(info.first || saved, saved);
      info.last = Math.max(info.last, saved);
    } catch { info.incomplete = true; }
    await setImmediate();
  }
  return { info, groups, links };
}

// A new entry must never be picked up by a recursive removal. Check each
// parent again and unlink a symbolic link itself, never its target.
async function release({ dir, made, tree }, links) {
  const entries = [];
  const stamp = (name, stat, target) => {
    const link = stat.isFile() && links.get(fileId(stat));
    if (!link) return fingerprint(name, stat, target);
    if (Number(stat.nlink) !== link.names) throw new Error();
    // Removing an earlier name changes ctime on the same inode. The file
    // identity, mode, size, mtime and bytes must still agree at each name.
    return fingerprint(name, stat, target, link.removed ? link.time : stat.ctimeNs);
  };
  if (!unchanged(dir, made) || tree !== (await treeState(dir, [""], new Set(), null, { entries, stamp })).tree) throw new Error();
  let i = 0;
  for (const { name, record, directory, bytes } of entries.reverse()) {
    if (++i % 32 === 0) await setImmediate();
    const file = path.join(dir, name), parent = path.dirname(file);
    if (!unchanged(dir, made) || fs.realpathSync(parent) !== parent) throw new Error();
    const stat = fs.lstatSync(file, { bigint: true });
    const target = stat.isSymbolicLink() ? fs.readlinkSync(file, { encoding: "buffer" }) : null;
    if (!Buffer.from(record).equals(Buffer.from(stamp(name, stat, target)))) throw new Error();
    if (directory) fs.rmdirSync(file);
    else {
      if (stat.isFile() ? contentOf(dir, name) !== bytes : !target) throw new Error();
      fs.unlinkSync(file);
      const link = stat.isFile() && links.get(fileId(stat));
      if (link) {
        link.names--;
        link.removed = true;
      }
    }
  }
  if (!unchanged(dir, made)) throw new Error();
  fs.rmdirSync(dir);
}

export class Recovery {
  reviews = new Map();

  async review(copies, device, ticket) {
    if (this.busy) return null;
    const previous = this.reviews.get(device);
    if (ticket !== undefined && (!previous || previous.ticket !== ticket)) return null;
    this.reviews.delete(device);
    this.busy = true;
    try {
      const { groups, info, links } = await inventory(copies);
      const digest = createHash("sha256").update(JSON.stringify(groups));
      for (const link of links.values()) digest.update(JSON.stringify(link));
      const snapshot = digest.digest("hex");
      if (ticket === undefined) {
        const item = { ticket: randomBytes(16).toString("hex"), snapshot };
        this.reviews.set(device, item);
        setTimeout(() => {
          if (this.reviews.get(device) === item) this.reviews.delete(device);
        }, 300_000).unref();
        return { ...info, ticket: item.ticket, low: !copies.roomy() };
      }
      if (previous.snapshot !== snapshot) return null;
      for (const group of groups) for (const part of group) await release(part, links);
      return { released: info.bytes };
    } catch { return null; }
    finally { this.busy = false; }
  }
}
