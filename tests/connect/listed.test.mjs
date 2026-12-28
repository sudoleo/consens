import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { instructions } from "../../connect/instructions.mjs";
import { listedAs, ownName } from "../../connect/listed.mjs";
import { tempDir } from "./helpers.mjs";

test("the service runs under the name of consens where the system shows it", (t) => {
  const node = path.join(tempDir(t), "node");
  const named = path.join(path.dirname(node), "consens");
  // An installation from before keeps its name, and what was allowed under it.
  assert.equal(ownName(node, "darwin"), node);
  fs.writeFileSync(named, "");
  assert.equal(ownName(node, "darwin"), named);
  assert.equal(ownName(named, "darwin"), named);
  assert.equal(ownName(node, "linux"), node);
  assert.equal(listedAs(node, "darwin"), "node");
  assert.equal(listedAs(named, "darwin"), "consens");
  assert.equal(listedAs("/Applications/consens.app/Contents/Resources/node", "darwin"), "consens");
  assert.equal(listedAs(node, "win32"), "");
});

test("the model knows the switch by the name the person sees, where it can need one", () => {
  const line = /consens is listed as "node"/;
  assert.match(instructions({ access: "all", listed: "node" }), line);
  assert.match(instructions({ access: "own", auto: true, listed: "node" }), line);
  assert.doesNotMatch(instructions({ access: "folder", listed: "node" }), line);
  assert.doesNotMatch(instructions({ access: "all", side: true, listed: "node" }), line);
  assert.doesNotMatch(instructions({ access: "all", listed: "" }), /Privacy & Security/);
});
