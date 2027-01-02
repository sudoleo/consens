/** When the person hears that their backups have grown, and when not again. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { hole } from "./backups.mjs";
import { Growth, MUCH } from "../../connect/growth.mjs";
import { Copies } from "../../connect/project.mjs";
import { look } from "../../connect/recovery.mjs";
import { backupSlot } from "../../connect/workspace.mjs";

const GB = 1024 ** 3;

function setup(t, free = 500 * GB) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "growth-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const disk = { free }, said = [];
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), free: () => disk.free });
  const made = () => new Growth({ copies: () => copies, tell: (saved) => said.push(saved) });
  const add = (size) => {
    const slot = backupSlot(copies.recovery(), { project: "P", title: "Chat" });
    hole(path.join(slot, "big"), size);
    return slot;
  };
  return { copies, disk, said, made, add };
}

test("growth: from ten gigabytes the person hears of it, and after a click only once as much has come again", async (t) => {
  const { said, made, add } = setup(t), growth = made();
  add(9 * GB);
  await growth.measure();
  assert.deepEqual(said, []);
  add(1 * GB);
  await growth.measure();
  await growth.measure();
  assert.deepEqual(said.splice(0), [{ bytes: MUCH }]);
  growth.putAway();
  assert.deepEqual(said.splice(0), [null]);
  // Also after a restart, and for every page.
  const again = made();
  const more = add(9 * GB);
  await again.measure();
  assert.deepEqual(said, []);
  add(1 * GB);
  await again.measure();
  assert.deepEqual(said.splice(0), [{ bytes: 20 * GB }]);
  // Cleared up by hand it goes by itself, and what comes then counts from there.
  fs.rmSync(more, { recursive: true });
  await again.measure();
  assert.deepEqual(said.splice(0), [null]);
  again.stop();
  growth.stop();
});

test("growth: a look that ended before it had seen all brings nothing back that was put away", (t) => {
  const { said, made } = setup(t), growth = made(), all = { bytes: 20 * GB, tight: false, partial: false };
  growth.took(all);
  growth.putAway();
  said.length = 0;
  growth.took({ bytes: 2 * GB, tight: false, partial: true });
  growth.took(all);
  assert.deepEqual(said, []);
  growth.took({ bytes: 2 * GB, tight: false, partial: false });
  growth.took(all);
  assert.deepEqual(said, [{ bytes: 20 * GB }]);
});

test("growth: a disk with little room is worth a word where the backups are a good part of it", async (t) => {
  const { copies, disk, said, made, add } = setup(t, 5 * GB), growth = made();
  add(200 * 1024 ** 2);
  await growth.measure();
  assert.deepEqual([said, (await look(copies)).tight], [[], false]);
  add(2 * GB);
  await growth.measure();
  assert.equal(said.length, 1);
  disk.free = 50 * GB;
  await growth.measure();
  assert.deepEqual(said.at(-1), null);
  growth.stop();
});

test("growth: what was put away counts from where the person cleared up to", async (t) => {
  const { said, made, add } = setup(t), growth = made(), first = add(30 * GB);
  await growth.measure();
  growth.putAway();
  fs.rmSync(first, { recursive: true });
  await growth.measure();
  assert.equal(said.length, 2);
  add(11 * GB);
  await growth.measure();
  assert.deepEqual(said.at(-1), { bytes: 11 * GB });
  growth.stop();
});
