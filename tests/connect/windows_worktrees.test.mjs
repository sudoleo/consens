import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { gitOf } from "../../connect/folder.mjs";
import { realFolder } from "../../connect/places.mjs";
import { Copies } from "../../connect/project.mjs";
import { Repository } from "../../connect/repository.mjs";
import { tempDir } from "./helpers.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], { cwd, stdio: "pipe" }).toString().trim();
const short = (dir) => execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], { cwd: dir, windowsVerbatimArguments: true }).toString().trim();

for (const [label, name, spelling] of [
  ["ordinary", "Shop"],
  ["spaces", "My project"],
  ["umlauts", "Größe der Knöpfe"],
  ["lowercase drive", "Shop", (dir) => dir[0].toLowerCase() + dir.slice(1)],
  ["case and slashes", "Shop", (dir) => dir.replace("Shop", "SHOP").replaceAll("\\", "/")],
  ["8.3", "Project directory", short],
  ["8.3 via picker", "Project directory", (dir) => realFolder(short(dir))],
  ["junction", "Shop", (dir) => {
    const link = path.join(path.dirname(dir), "Link");
    fs.symlinkSync(dir, link, "junction");
    return link;
  }],
  ["OneDrive-like", "OneDrive - Example/Documents/Shop"],
]) {
  test(`Windows project with ${label} gets a branch in its own repository`, { skip: process.platform !== "win32" }, async (t) => {
    const dir = realFolder(tempDir(t)), project = path.join(dir, name);
    fs.mkdirSync(project, { recursive: true });
    git(project, "init", "-q", "-b", "main");
    git(project, "commit", "-qm", "start", "--allow-empty");
    const given = spelling ? spelling(project) : project;
    if (spelling === short && !/~\d/.test(given)) return t.skip("No short names on this volume");
    const copies = new Copies({ dir: path.join(dir, "copies"), files: path.join(dir, "files"), repository: new Repository({ tmp: () => dir }), log: (...event) => t.diagnostic(JSON.stringify(event)) });
    const add = copies.trees.add.bind(copies.trees);
    copies.trees.add = async (fit, folder, options) => {
      try { return await add(fit, folder, options); }
      finally { t.diagnostic(JSON.stringify({ given, project, common: fit.common, linked: gitOf(folder)?.common })); }
    };
    const made = await copies.make(given, "Task");
    assert.equal(made.tree?.branch, "consens/task");
    assert.equal(git(made.folder, "branch", "--show-current"), "consens/task");
    assert.equal(git(project, "rev-parse", "consens/task"), git(project, "rev-parse", "main"));
    assert.equal(git(project, "branch", "--show-current"), "main");
  });
}
