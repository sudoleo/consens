/** Run directly in a disposable CI runner. Includes actual checkout, snapshot and removal. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";

for (const count of process.argv.slice(2).map(Number)) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "measure-")));
  const project = path.join(dir, "Project");
  fs.mkdirSync(project);
  const git = (args, input) => execFileSync("git", args, { input, cwd: project, stdio: "pipe" }).toString().trim();
  const names = Array.from({ length: count }, (_, i) => "d" + Math.floor(i / 250) + "/f" + i);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "t@example.org"]);
  const start = performance.now(), seconds = from => +((performance.now() - from) / 1000).toFixed(3);
  for (const text of ["old", "new"]) {
    if (text === "new") git(["switch", "-qc", "answer"]);
    const blob = git(["hash-object", "-w", "--stdin"], text);
    git(["update-index", "-z", "--index-info"], names.map(name => "100644 " + blob + "\t" + name + "\0").join(""));
    git(["commit", "-qm", text]);
  }
  git(["switch", "-q", "main"]);
  const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }), log: console.log });
  const { id, folder, tree } = await copies.make(project, "work", undefined, undefined, { base: "answer" });
  assert.ok(tree);
  const head = git(["rev-parse", "main"]), commit = git(["rev-parse", "answer"]);
  console.log("prepared", process.platform, count, seconds(start));
  const merging = performance.now();
  const result = await copies.trees.merge(project, { branch: tree.branch, commit, head, into: "main" });
  const merge = seconds(merging);
  assert.equal(result.files, count);
  assert.equal(fs.readFileSync(path.join(project, names.at(-1)), "utf8"), "new");
  console.log("merged", process.platform, count, merge);
  const removing = performance.now();
  const check = () => copies.unsaved(id, () => true, true, true);
  const first = await check(), last = await check();
  assert.equal(first.snapshot, last.snapshot);
  assert.deepEqual([last.files, last.git], [0, false]);
  copies.prepareDiscard(id, last.snapshot, last.grown?.branch, null, last.matches);
  await copies.drop(id, { checked: true });
  assert.ok(!fs.existsSync(folder) && !fs.existsSync(copies.path(id)));
  console.log("measured", JSON.stringify({ platform: process.platform, count, merge, cleanup: seconds(removing) }));
}
