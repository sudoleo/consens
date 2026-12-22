/** What proves that a change was the AI's. Every report here is one that Claude Code 2.1.355 or Codex 0.179.0 really sent. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { Wrote, claudeWrote, codexWrote } from "../../connect/wrote.mjs";
import { tempDir } from "./helpers.mjs";

const folder = tempDir();
const at = (name) => path.join(folder, name);
function played(files, steps) {
  const wrote = new Wrote(folder);
  wrote.add(steps);
  const states = wrote.play((name) => { const known = name.split(path.sep).join("/"); return Object.hasOwn(files, known) ? Buffer.from(files[known]) : null; });
  return Object.fromEntries([...states].map(([name, bytes]) => [name.split(path.sep).join("/"), bytes && String(bytes)]));
}

const CREATE = { type: "create", filePath: at("sub/neu.txt"), content: "hallo\nwelt", structuredPatch: [], originalFile: null, userModified: false };
const QUOTES = {
  filePath: at("b.txt"), oldString: "zwei “x”", newString: "drei \"y\"", originalFile: "eins\nzwei “x”\neins\n", userModified: false, replaceAll: false,
  structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [" eins", "-zwei “x”", "+drei “y”", " eins"] }],
};
const ALL = {
  filePath: at("c.txt"), oldString: "a", newString: "A", originalFile: "a\nb\na", replaceAll: true,
  structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: ["-a", "+A", " b", "-a", "\\ No newline at end of file", "+A", "\\ No newline at end of file"] }],
};
const OVER = { type: "update", filePath: at("c.txt"), content: "ganz neu\n", originalFile: "A\nb\nA", structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 1, lines: [] }] };

test("Claude Code's reports lead to the files it left", () => {
  const files = { "b.txt": "eins\r\nzwei “x”\r\neins\r\n", "c.txt": "a\nb\na" };
  assert.deepEqual(played(files, [CREATE, QUOTES, ALL].flatMap(claudeWrote)), { "sub/neu.txt": "hallo\nwelt", "b.txt": "eins\r\ndrei “y”\r\neins\r\n", "c.txt": "A\nb\nA" });
  assert.equal(played(files, [ALL, OVER].flatMap(claudeWrote))["c.txt"], "ganz neu\n");
  // Another tool's result, an error, or nothing at all.
  for (const other of [undefined, "Error", { stdout: "x" }, { type: "text", file: { filePath: at("a") } }]) assert.deepEqual(claudeWrote(other), []);
});

const CHANGES = [
  { path: at("a.txt"), kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-eins\n+zwei\n" },
  { path: at("b.txt"), kind: { type: "update", move_path: null }, diff: "@@ -1,3 +1,3 @@\n eins\r\n-zwei\r\n-drei\n\\ No newline at end of file\n+ZWEI\r\n+drei\r\n" },
  { path: at("c.txt"), kind: { type: "update", move_path: null }, diff: "@@ -3,3 +3,3 @@\n z2\n-z3\n+Z3\n z4\n@@ -21,2 +21,3 @@\n z20\n+neu\n z21\n" },
  { path: at("d.txt"), kind: { type: "delete" }, diff: "weg\n" },
  { path: at("e.txt"), kind: { type: "update", move_path: at("sub/f.txt") }, diff: `@@ -1,2 +1,2 @@\n um\n-zug\n+ZUG\n\n\nMoved to: ${at("sub/f.txt")}` },
  { path: at("sub/neu.txt"), kind: { type: "add" }, diff: "x\ny\n" },
];
const FILES = { "a.txt": "eins\n", "b.txt": "eins\r\nzwei\r\ndrei", "c.txt": Array.from({ length: 30 }, (_, i) => `z${i}\n`).join(""), "d.txt": "weg\n", "e.txt": "um\nzug\n" };

test("Codex' reports lead to the files it left", () => {
  const found = played(FILES, codexWrote({ status: "completed", changes: CHANGES }));
  assert.deepEqual({ ...found, "c.txt": found["c.txt"].split("\n").slice(2, 23).join() }, {
    "a.txt": "zwei\n", "b.txt": "eins\r\nZWEI\r\ndrei\r\n", "d.txt": null, "e.txt": null, "sub/f.txt": "um\nZUG\n", "sub/neu.txt": "x\ny\n",
    "c.txt": "z2,Z3,z4,z5,z6,z7,z8,z9,z10,z11,z12,z13,z14,z15,z16,z17,z18,z19,z20,neu,z21",
  });
  for (const status of ["declined", "failed", "inProgress"]) assert.deepEqual(codexWrote({ status, changes: CHANGES }), []);
});

test("a report that does not fit what was there proves nothing", () => {
  const codex = (files) => played({ ...FILES, ...files }, codexWrote({ status: "completed", changes: CHANGES }));
  assert.equal(codex({ "a.txt": "mine\n" })["a.txt"], undefined);
  assert.equal(codex({ "d.txt": "mine\n" })["d.txt"], undefined);
  assert.equal(codex({ "sub/neu.txt": "mine\n" })["sub/neu.txt"], undefined, "it wrote over something it did not know");
  assert.equal(codex({ "sub/f.txt": "mine\n" })["sub/f.txt"], undefined);
  assert.equal(played({ "c.txt": "a\nb\nmine" }, claudeWrote(OVER))["c.txt"], undefined);
  assert.equal(played({ "b.txt": "eins\r\nzwei “x”\neins\r\n" }, claudeWrote(QUOTES))["b.txt"], "eins\r\ndrei “y”\r\neins\r\n", "Claude Code gives a file one kind of line end");
  assert.equal(played({}, [...claudeWrote(ALL), ...claudeWrote(OVER)])["c.txt"], undefined, "and nothing after it does either");
});

test("a file of any length, and both ends of a move or none", () => {
  const long = "x\n".repeat(160_000);
  const steps = codexWrote({ status: "completed", changes: [{ path: at("long.txt"), kind: { type: "update", move_path: null }, diff: "@@ -160001 +160001 @@\n-end\n+END\n" }, ...CHANGES] });
  const found = played({ ...FILES, "long.txt": `${long}end\n` }, steps);
  assert.ok(found["long.txt"] === `${long}END\n` && found["a.txt"] === "zwei\n");
  const other = played({ ...FILES, "e.txt": "somebody else's\n" }, codexWrote({ status: "completed", changes: CHANGES }));
  assert.deepEqual([other["e.txt"], other["sub/f.txt"], other["d.txt"]], [undefined, undefined, null]);
});

test("a file counts under the name the disk has for it", { skip: process.platform === "linux" }, () => {
  fs.writeFileSync(at("Notes long name.txt"), "x");
  const wrote = new Wrote(folder);
  assert.equal(wrote.name(at("notes LONG name.txt"), true), "Notes long name.txt");
  assert.equal(wrote.name(at("notes LONG name.txt")), "notes LONG name.txt", "one that has gone keeps the name it was given");
  const short = process.platform === "win32" && spawnSync("cmd", ["/c", "for", "%I", "in", `("${at("Notes long name.txt")}")`, "do", "@echo", "%~snxI"], { encoding: "utf8", windowsVerbatimArguments: false }).stdout.trim();
  if (short && short.includes("~")) assert.equal(wrote.name(at(short), true), "Notes long name.txt");
});

test("both programs' reports get through, also those of a helper", () => {
  const seen = [];
  const emit = (event) => { if (event.k === "wrote") seen.push(...event.steps.map((step) => path.relative(folder, step.path))); };
  const claude = new ClaudeTurn({ workspace: folder, emit, finish: () => {} });
  const result = (more) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }, ...more });
  claude.message(result({ tool_use_result: CREATE }));
  claude.message(result({ tool_use_result: ALL, parent_tool_use_id: "t0" }));
  claude.message(result({ tool_use_result: "Error: no" }));
  const codex = new ChatGPTTurn({ workspace: folder, emit, finish: () => {}, thread: "t", model: "m" });
  const item = { type: "fileChange", id: "c1", status: "completed", changes: CHANGES.slice(0, 1) };
  codex.notification("item/started", { threadId: "t", item: { ...item, status: "inProgress" } });
  codex.notification("item/completed", { threadId: "t", item });
  assert.deepEqual(seen, [path.join("sub", "neu.txt"), "c.txt", "a.txt"]);
});
