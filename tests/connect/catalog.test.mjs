import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { commandMode, containedByDefault } from "../../connect/policy.mjs";
import { CATALOG, PROVIDERS, planModel } from "../../connect/providers/catalog.mjs";

const CONNECT = fileURLToPath(new URL("../../connect", import.meta.url));

test("a model names its plan, and anything else names none", () => {
  for (const id of PROVIDERS) assert.deepEqual(planModel(`plan:${id}:some-model[1m]`), { provider: id, model: "some-model[1m]" });
  for (const other of [undefined, null, "", 7, "plan:claude", "plan:claude:", "plan:unknown:model", "plan:constructor:model", "consens:claude:model", " plan:claude:opus"]) assert.deepEqual(planModel(other), {}, String(other));
});

test("every plan says all of itself", () => {
  const fields = Object.keys(CATALOG.claude).sort();
  for (const [id, entry] of Object.entries(CATALOG)) {
    assert.deepEqual(Object.keys(entry).sort(), fields, id);
    assert.ok(entry.name && entry.reads && entry.maker.provider && entry.maker.provider_label && entry.small.length, id);
  }
  assert.equal(new Set(Object.values(CATALOG).map(({ maker }) => maker.provider)).size, PROVIDERS.length, "a note names its plan by the maker");
});

test("which plans there are stands in one place", () => {
  const pairs = /claude\|chatgpt|chatgpt\|claude|\[\s*"claude",\s*"chatgpt"\s*\]/;
  // Records of what was used can be read of these two, and this order is written into them.
  const own = { "spent.mjs": 1, "servers.mjs": 1 };
  for (const name of fs.readdirSync(CONNECT, { recursive: true }).filter((file) => file.endsWith(".mjs"))) {
    const found = fs.readFileSync(path.join(CONNECT, name), "utf8").split("\n").filter((line) => pairs.test(line)).length;
    assert.equal(found, own[name] || 0, name);
  }
});

test("commands of a program whose sandbox nobody measured ask, whatever was set for it", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    assert.equal(containedByDefault("another", platform), false, platform);
    for (const access of ["own", "folder"]) for (const allowed of [undefined, true]) assert.equal(commandMode({ provider: "another", access, sandbox: true, allowed, platform }), "asks", `${platform} ${access}`);
  }
  assert.equal(commandMode({ provider: "another", access: "own", sandbox: true, allowed: false }), "");
  // Whoever gave a chat the whole computer gave it to every plan.
  assert.equal(commandMode({ provider: "another", access: "all", sandbox: true }), "free");
});
