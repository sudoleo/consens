/** Disposable runner only. Count actual backup bytes after five chats.
 * Run both with independent package files and with a shared installation. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Copies } from "../../connect/project.mjs";
import { Recovery } from "../../connect/recovery.mjs";
import { Repository } from "../../connect/repository.mjs";

for (const shared of [false, true]) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "space-")));
  const project = path.join(dir, "Project");
  fs.mkdirSync(project);
  const git = (...args) => execFileSync("git", args, { cwd: project, stdio: "pipe" }).toString().trim();
  const packages = root => path.join(root, "node_modules", "pkg");
  const source = (root, i, n) => fs.writeFileSync(path.join(root, "f" + i), String(n).padEnd(4096, "."));
  for (let i = 0; i < 1000; i++) source(project, i, 0);
  fs.writeFileSync(path.join(project, ".gitignore"), "node_modules/\n");
  fs.mkdirSync(packages(project), { recursive: true });
  for (let i = 0; i < 2048; i++) fs.writeFileSync(path.join(packages(project), i + ".js"), String(i).padEnd(32768, "."));
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "t@example.org");
  git("add", ".");
  git("commit", "-qm", "start");
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }) });
  const merge = [], discard = [];
  for (let n = 1; n <= 5; n++) {
    const { id, folder, tree } = await copies.make(project, "work" + n);
    fs.mkdirSync(packages(folder), { recursive: true });
    for (let i = 0; i < 2048; i++) {
      const file = root => path.join(packages(root), i + ".js");
      if (shared) fs.linkSync(file(project), file(folder));
      else fs.copyFileSync(file(project), file(folder));
    }
    const bin = path.join(folder, "node_modules", ".bin");
    fs.mkdirSync(bin);
    if (process.platform === "win32") fs.symlinkSync(packages(folder), path.join(bin, "tool"), "junction");
    else fs.symlinkSync("../pkg/0.js", path.join(bin, "tool"));
    for (const i of [1, 2]) source(folder, i, n);
    const head = git("rev-parse", "HEAD");
    await copies.trees.commit(folder, "work");
    const start = performance.now();
    const result = await copies.trees.merge(project, { branch: tree.branch, commit: git("rev-parse", tree.branch), head, into: "main", recovery: copies.recovery() });
    merge.push(Math.round(performance.now() - start));
    assert.equal(result.files, 2);
    const before = performance.now();
    const first = await copies.unsaved(id, () => true, false, true);
    const lost = await copies.unsaved(id, () => true, true, true);
    assert.deepEqual([lost.files, lost.git, lost.snapshot], [0, false, first.snapshot]);
    copies.prepareDiscard(id, lost.snapshot, lost.grown?.branch, null, lost.matches);
    copies.park(id, lost);
    await copies.drop(id, { checked: true });
    assert.ok(!fs.existsSync(copies.path(id)));
    discard.push(Math.round(performance.now() - before));
  }
  const recovery = new Recovery();
  const start = performance.now();
  const { bytes, copies: kept, merges, ticket } = await recovery.review(copies, "device");
  assert.deepEqual([kept, merges], [5, 5]);
  console.log("typical", JSON.stringify({ shared, bytes, merge, discard, review: Math.round(performance.now() - start) }));
  assert.equal((await recovery.review(copies, "device", ticket)).released, bytes);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
