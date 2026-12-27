import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { placeMarks, readMarks } from "../../connect/marks.mjs";
import { Objections } from "../../connect/objections.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { WorkLog, lineOf } from "../../connect/worklog.mjs";
import { tempDir } from "./helpers.mjs";

const LINES = "@@ line 3\n const a = 1;\n-const vat = 0.16;\n+const vat = 0.19;\n const b = 2;\n@@ line 40\n-  return sum;\n+  return sum + vat;";

test("a copied line is found among the changed ones, with its number in the file", () => {
  assert.deepEqual(lineOf(LINES, "const vat = 0.19;"), { code: "const vat = 0.19;", line: 4 });
  assert.deepEqual(lineOf(LINES, "+  return sum + vat;"), { code: "return sum + vat;", line: 40 });
  assert.deepEqual(lineOf(LINES, "return   sum;"), { code: "return sum;", line: 40, before: true });
  assert.deepEqual(lineOf(LINES, "const b"), { code: "const b = 2;", line: 5 }, "a part of a line, too");
  assert.deepEqual(lineOf("+one two\n+three", "three"), { code: "three", line: 2 }, "a new file begins at its first line");
  assert.deepEqual(lineOf("+one\n[… 90 characters left out …]\n+three four", "three four"), { code: "three four" }, "behind a gap nobody knows the number");
  for (const code of ["nowhere to be found", "", "}"]) assert.deepEqual(lineOf(LINES, code), {}, code);
});

test("a mark on the work carries its file and line, or the file alone, or neither", () => {
  const log = new WorkLog({ folder: "/w", home: "/home/x" });
  const wrote = (file, was, text) => log.add({ k: "wrote", steps: [{ path: file, was, text }] });
  wrote("/w/src/a.js", "one\ntwo\n", "one\nzwei\n");
  log.add({ k: "tool", id: "c", name: "command", state: "succeeded", command: "npm test", output: "ok", exit_code: 0 });
  log.add({ k: "wrote", steps: [{ path: "/w/b.js", was: "x\n", text: "y\n" }, { path: "/w/c.js", was: "x\n", text: "z z z\n" }] });
  wrote("/elsewhere/d.js", "x\n", "long line\n");
  const reply = JSON.stringify({ marks: [{ entry: 1, code: "+zwei\n+drei", kind: "doubtful", note: "Why?" }, { entry: 1, kind: "doubtful", note: "All of it." }, { entry: 2, code: "npm test", kind: "doubtful", note: "Ran?" },
    { entry: 3, code: "z z z", kind: "doubtful", note: "Three." }, { entry: 3, kind: "doubtful", note: "Both." }, { entry: 4, code: "long line", kind: "doubtful", note: "Not here." }] });
  const marks = readMarks(reply, (entry) => Boolean(log.place(entry)));
  const { process } = placeMarks("An answer.", "OpenAI", marks, (entry, code) => log.place(entry, code));
  assert.deepEqual(process.map(({ file, line, code }) => [file, line, code]), [["src/a.js", 2, "zwei"], ["src/a.js", undefined, undefined], [undefined, undefined, undefined], ["c.js", 1, "z z z"], [undefined, undefined, undefined], [undefined, undefined, undefined]]);
});

test("the objections to a whole branch: over every chat of the folder, and only while they still stand", (t) => {
  const dir = tempDir(t), folder = path.join(dir, "shop");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  const write = (text) => fs.writeFileSync(path.join(folder, "src", "a.js"), text);
  const store = new ChatStore(dir);
  const mark = (note, more = {}) => ({ model: "OpenAI", kind: "doubtful", note, entry: 1, mark: 1, file: "src/a.js", ...more });
  const chats = ["Preis", "Größe", "Anderswo", "Flüchtig"].map((title) => store.create({ title, temporary: title === "Flüchtig" }));
  const answer = (chat, at, marks, { files = ["src/a.js"], status = "completed", findings = [] } = {}) => {
    const turn = { id: `${at}`.padStart(32, "0"), chat_id: chat.id, position: chat.turn_count + 1, completed_at: `2026-12-25T0${at}:00:00Z`, changes: { files: files.map((name) => ({ path: name })) },
      ...(marks ? { agent_review: { audit: { claims: [], unplaced: [], process: marks, reviewers: [{ status }], feedback: { findings } } } } : {}) };
    store.saveTurn(turn);
    Object.assign(chat, { turn_count: turn.position, turns: [...chat.turns, turn.id] });
    store.save(chat);
    return turn;
  };
  write("one\n  const vat = 0.16;\nthree\n");
  answer(chats[0], 1, [mark("Outdated rate.", { code: "const vat = 0.16;", line: 1 }), mark("Gone by now.", { code: "const old = 1;", line: 9 }), mark("Was needed.", { code: "check();", before: true, line: 3 }), mark("Settled.", { code: "three", finding: "f1" })], { findings: [{ id: "f1", state: "corrected" }] });
  answer(chats[1], 2, [mark("The whole file.")]);
  answer(chats[1], 3, null);
  answer(chats[1], 4, null, { files: ["other.js"] });
  answer(chats[2], 5, [mark("Elsewhere.")]);
  answer(chats[3], 6, [mark("Not kept.")]);
  const shared = answer(chats[0], 7, null);
  shared.changes.files[0].unsure = true;
  store.saveTurn(shared);
  const objections = new Objections({ store, place: (id) => (id === chats[2].id ? "/other" : folder) });
  const look = () => objections.of(folder, [{ folder: "", names: new Set(["src/a.js"]) }], chats[1].id)[0];
  assert.deepEqual(look(), { answers: 3, checked: 2, total: 2, open: [
    { kind: "doubtful", note: "Outdated rate.", model: "OpenAI", file: "src/a.js", line: 2, code: "const vat = 0.16;", chat: chats[0].id, turn: "1".padStart(32, "0"), title: "Preis" },
    { kind: "doubtful", note: "Was needed.", model: "OpenAI", file: "src/a.js", line: 3, code: "check();", before: true, chat: chats[0].id, turn: "1".padStart(32, "0"), title: "Preis" }] },
    "the one on a whole file ends with the next change of that file");
  write("one\n  const vat = 0.19;\ncheck();\n");
  assert.deepEqual([look().open, look().total], [[], 0], "the file itself says what is settled");
  assert.deepEqual(objections.of(folder, [{ folder: "src", names: new Set(["a.js"]) }])[0].answers, 3, "a repository within the folder");
  assert.deepEqual(objections.of(folder, [{ folder: "", names: new Set() }])[0], { answers: 0, checked: 0, open: [], total: 0 });
});
