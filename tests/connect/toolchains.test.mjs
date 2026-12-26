import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { runtimes } from "../../connect/contained.mjs";
import { claudeSettings } from "../../connect/policy.mjs";
import { behindLinks, toolchains } from "../../connect/toolchains.mjs";
import { tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

/** A person's folder with these programs, and links where the text begins with "->". */
function person(files) {
  const home = fs.realpathSync(tempDir());
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (text.startsWith("->")) fs.symlinkSync(path.join(home, text.slice(2)), file);
    else fs.writeFileSync(file, text, { mode: 0o755 });
  }
  const at = (...dirs) => toolchains({ home, search: dirs.map((dir) => path.join(home, dir)).join(":") }).map((one) => path.relative(home, one)).sort();
  return { home, at };
}

test("a program in the person's own folder can be read with its installation, and nothing beside it", posix, () => {
  const { at } = person({
    ".nvm/versions/node/v26/bin/node": "", ".nvm/alias/default": "",
    ".local/opt/node/bin/node": "", ".local/opt/node/bin/npm": "", ".local/bin/node": "->.local/opt/node/bin/node", ".local/bin/uv": "", ".local/share/keyrings/login": "",
    ".volta/bin/volta-shim": "", ".volta/bin/node": "->.volta/bin/volta-shim",
    ".pyenv/shims/python3": "", ".cargo/bin/cargo": "", ".cargo/credentials.toml": "", ".rustup/settings.toml": "",
    "Library/pnpm/nodejs/26/bin/node": "", "bin/deno": "",
  });
  assert.deepEqual(at(".nvm/versions/node/v26/bin"), [".nvm/versions"], "every version, as a project may name another one");
  assert.deepEqual(at(".local/bin"), [".local/bin/node", ".local/bin/uv", ".local/opt/node", ".nvm/versions"], "never the whole of .local");
  assert.deepEqual(at(".volta/bin"), [".nvm/versions", ".volta"]);
  assert.deepEqual(at(".pyenv/shims"), [".nvm/versions", ".pyenv"]);
  assert.deepEqual(at(".cargo/bin"), [".cargo/bin/cargo", ".nvm/versions", ".rustup"], "the login for the registry lies beside it");
  assert.deepEqual(at("Library/pnpm/nodejs/26/bin"), [".nvm/versions", "Library/pnpm/nodejs/26"]);
  assert.deepEqual(at("bin"), [".nvm/versions", "bin/deno"]);
  assert.deepEqual(at(".nvm/versions/node/v26/bin", ".local/bin"), [".local/bin/uv", ".nvm/versions"], "of two only the one that is started");
  assert.deepEqual(toolchains({ home: "/nowhere", search: "/usr/bin" }), []);
});

test("a project starts the version it was made with, though PATH does not name it", posix, () => {
  const { home, at } = person({
    ".local/share/uv/python/cpython-3.12/bin/python3.12": "", ".local/share/uv/credentials/x": "", ".pyenv/versions/3.13.1/bin/python": "", ".elsewhere/x": "",
  });
  assert.deepEqual(at(), [".local/share/uv/python", ".pyenv/versions"], "never what uv keeps beside them");
  assert.deepEqual(runtimes("", home).folders.map((dir) => path.relative(home, dir)), at(), "a program that keeps running reads the same");
  fs.mkdirSync(path.join(home, ".rbenv"));
  fs.symlinkSync(path.join(home, ".elsewhere"), path.join(home, ".rbenv/versions"));
  assert.equal(at().length, 2, "a link leads somewhere else");
});

test("a program found by a link is found without it too, and starts no other program than before", posix, () => {
  const { home } = person({ ".local/opt/node/bin/node": "", ".local/bin/node": "->.local/opt/node/bin/node", ".local/bin/tool": "", "work/bin/python3": "", ".tools/bin/python3": "->work/bin/python3" });
  const search = [path.join(home, ".local/bin"), path.join(home, ".tools/bin"), "/usr/bin"].join(":");
  assert.equal(behindLinks(search, { home }), `${search}:${home}/.local/opt/node/bin`);
  assert.equal(behindLinks("/usr/bin", { home }), "/usr/bin");
});

test("what a chat can write names no place for the next one to read", posix, () => {
  const { at } = person({
    "private.txt": "", ".ssh/bin/node": "", "work/shop/bin/node": "->private.txt", "work/shop/bin/python3": "",
    ".local/bin/node": "->work/shop/bin/python3", ".tools/x/bin/node": "->.ssh/bin/node", "Library/Mobile Documents/x/bin/node": "",
  });
  for (const dir of ["work/shop/bin", ".local/bin", "Library/Mobile Documents/x/bin", ".ssh/bin"]) assert.deepEqual(at(dir), [], dir);
  assert.deepEqual(at(".tools/x/bin"), [".tools/x"], "the place of the link, never the keys");
});

test("a locked command starts a program from there and changes nothing in it", posix, () => {
  const home = fs.realpathSync(tempDir()), programs = [path.join(home, ".local/opt/node")];
  for (const access of ["own", "folder"]) {
    const { filesystem } = claudeSettings({ workspace: "/w", tmp: "/t", home, commands: "contained", access, programs }).sandbox;
    assert.ok(filesystem.denyRead.includes(home) && filesystem.allowRead.includes(programs[0]), access);
    assert.deepEqual(filesystem.allowWrite, ["/t"]);
  }
});

test("the Mac's sandbox finds the program by its link", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") }, () => {
  const { home } = person({ ".local/opt/node/bin/node": "#!/bin/sh\necho started\n", ".local/bin/node": "->.local/opt/node/bin/node" });
  const starts = (open) => spawnSync("/usr/bin/sandbox-exec", ["-p", `(version 1)(allow default)(deny file-read* (subpath "${home}"))${open.map((one) => `(allow file-read* (subpath "${one}"))`).join("")}`,
    "/bin/sh", "-c", "node"], { encoding: "utf8", cwd: "/", env: { PATH: `${home}/.local/bin` } });
  assert.notEqual(starts([]).status, 0, "the trouble is there without it");
  assert.equal(starts(toolchains({ home, search: `${home}/.local/bin` })).stdout, "started\n");
});
