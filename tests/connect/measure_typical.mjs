/** Disposable runner only. Time the operations separately from fixture creation. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";

for (const count of process.argv.slice(2).map(Number)) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "typical-")));
  const project = path.join(dir, "Project");
  fs.mkdirSync(project);
  const git = (...args) => execFileSync("git", args, { cwd: project, stdio: "pipe" }).toString().trim();
  const names = Array.from({ length: count }, (_, i) => "d" + Math.floor(i / 250) + "/f" + i);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "t@example.org");
  for (const [i, name] of names.entries()) {
    if (i % 250 === 0) fs.mkdirSync(path.dirname(path.join(project, name)));
    fs.writeFileSync(path.join(project, name), name.padEnd(1024, "."));
  }
  git("add", ".");
  git("commit", "-qm", "start");
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }), log: console.log });
  for (const changed of [2, 50]) {
    const { id, folder, tree } = await copies.make(project, "work" + changed);
    assert.ok(tree);
    const head = git("rev-parse", "main");
    const result = { platform: process.platform, count, changed };
    async function time(step, work) {
      const start = performance.now();
      let last = start, gap = 0;
      const tick = () => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; };
      const timer = setInterval(tick, 5);
      try { return await work(); }
      finally { clearInterval(timer); tick(); result[step] = [Math.round(last - start), Math.round(gap)]; }
    }
    const change = text => {
      for (const name of names.slice(0, changed)) fs.writeFileSync(path.join(folder, name), (name + text).padEnd(1024, "!"));
    };
    change("edited " + changed);
    const quick = await time("preview", () => copies.changes(id, () => true, false, { preview: true }));
    assert.equal(quick.files.length, changed);
    const shown = await time("compare", () => copies.stood(id));
    await time("commit", () => copies.trees.commit(folder, "work", { seen: shown.seen }));
    const commit = git("rev-parse", tree.branch);
    const merged = await time("merge", () => copies.trees.merge(project, { branch: tree.branch, commit, head, into: "main" }));
    assert.equal(merged.files, changed);
    const area = path.join(project, ".git");
    const slot = fs.readdirSync(area).find(n => n.startsWith("consens-saved-") && !result[n] && fs.existsSync(path.join(area, n, "old", String(changed - 1))));
    const saved = path.join(area, slot);
    result.mergeBytes = fs.readdirSync(saved, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).reduce((sum, e) => sum + fs.statSync(path.join(e.parentPath, e.name)).size, 0);
    const first = await time("warn", () => copies.unsaved(id, () => true, false, true));
    await time("confirm", async () => {
      const lost = await copies.unsaved(id, () => true, true, true);
      assert.equal(first.snapshot, lost.snapshot);
      assert.deepEqual([lost.files, lost.git], [0, false]);
      copies.prepareDiscard(id, lost.snapshot, lost.grown?.branch, null, lost.matches);
      copies.park(id, lost);
      await copies.drop(id, { checked: true });
      result.copyBytes = lost.bytes;
    });
    assert.ok(!fs.existsSync(folder) && !fs.existsSync(copies.path(id)));
    console.log("typical", JSON.stringify(result));
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
