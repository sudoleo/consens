/** What the list under an answer shows, and that looking at a folder never changes anything in it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Changes } from "../../connect/changes.mjs";
import { lineDiff } from "../../connect/diff.mjs";
import { computer, fullDisk, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const [CHAT, TURN, NEXT] = ["a", "b", "c"].map((letter) => letter.repeat(32));

function place(files, limits) {
  const [folder, dir, chat] = ["project", "changes", "chat"].map((name) => path.join(tempDir(), name));
  for (const made of [folder, chat]) fs.mkdirSync(made);
  const at = (name) => path.join(folder, name);
  const write = (name, text) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const logged = [];
  const changes = new Changes({ dir, limits, kept: () => path.join(chat, "changes"), log: (_event, { error }) => logged.push(error) });
  return {
    folder, dir, chat, changes, at, write, logged,
    async answer(change, turn = TURN) {
      const job = changes.begin({ chat: CHAT, turn, folder });
      await change(job);
      return changes.finish(job);
    },
    lines: (index, turn = TURN) => changes.lines(CHAT, turn, index),
  };
}
const kinds = (changes) => Object.fromEntries(changes.files.map(({ path: name, kind, lines }) => [name, lines ? kind : `${kind}, no lines`]));

/** Every file and folder with what would tell that somebody touched it, except the time it was last read. */
function everything(folder) {
  return fs.readdirSync(folder, { recursive: true }).sort().map((name) => {
    const { ino, size, mode, mtimeMs, ctimeMs, nlink } = fs.lstatSync(path.join(folder, name));
    return [name, ino, size, mode, mtimeMs, ctimeMs, nlink];
  });
}

test("changed, new and deleted files are listed with their lines, and nothing in the folder is touched for it", async () => {
  const { answer, write, at, lines, folder, dir, chat } = place({ "a.txt": "one\ntwo\n", "old.txt": "old\n", "same.txt": "x", "pic.png": "\0\u0001", "src/deep/b.js": "1\n" });
  let after;
  const begun = everything(folder);
  const changes = await answer(() => {
    assert.deepEqual(everything(folder), begun, "before the answer");
    write("a.txt", "one\nzwei\n");
    write("new/n.txt", "new\n");
    write("same.txt", "x");
    write("pic.png", "\0\u0002\u0003");
    fs.rmSync(at("old.txt"));
    after = everything(folder);
  });
  assert.deepEqual(everything(folder), after, "after the answer");
  assert.deepEqual(kinds(changes), { "a.txt": "changed", "new/n.txt": "added", "old.txt": "deleted", "pic.png": "changed, no lines" });
  assert.deepEqual(Object.keys(changes), ["files", "more"]);
  assert.deepEqual(changes.files[0], { path: "a.txt", kind: "changed", added: 1, removed: 1, lines: true });
  assert.deepEqual(lines(0), { path: "a.txt", kind: "changed", lines: [[" ", "one"], ["-", "two"], ["+", "zwei"]], from: "1 1", cut: false });
  assert.deepEqual([lines(1).lines, lines(2).lines, lines(3), lines(9), lines(0, NEXT)], [[["+", "new"]], [["-", "old"]], null, null, null]);
  if (process.platform !== "win32") for (const file of [path.join(chat, "changes", `${TURN}.json`), ...fs.readdirSync(dir, { recursive: true }).map((name) => path.join(dir, name))]) assert.equal(fs.statSync(file).mode & 0o077, 0, file);
  assert.equal(await answer(() => {}, NEXT), null);
});

test("a file with a second name is listed and its content is neither copied nor shown", posix, async () => {
  const { answer, folder, at, write, dir } = place({ "a.txt": "x\n" });
  const elsewhere = path.join(tempDir(), "secret");
  fs.writeFileSync(elsewhere, "secret\n");
  fs.linkSync(elsewhere, at("hard.txt"));
  fs.symlinkSync(elsewhere, at("soft.txt"));
  const changes = await answer(() => { fs.appendFileSync(at("hard.txt"), "more\n"); fs.linkSync(elsewhere, at("second.txt")); write("a.txt", "y\n"); });
  assert.deepEqual(kinds(changes), { "a.txt": "changed", "hard.txt": "changed, no lines", "second.txt": "added, no lines" });
  assert.ok(!fs.readdirSync(dir, { recursive: true }).some((name) => { const file = path.join(dir, name); return fs.statSync(file).isFile() && fs.readFileSync(file, "utf8").includes("secret"); }));
  assert.ok(folder);
});

test("only new rights are listed as such, and a file nobody may read any more has not changed", posix, async () => {
  const { answer, at } = place({ "a.sh": "x\n", "b.txt": "y\n" });
  const changes = await answer(() => { fs.chmodSync(at("a.sh"), 0o755); fs.chmodSync(at("b.txt"), 0o000); });
  fs.chmodSync(at("b.txt"), 0o644);
  assert.deepEqual(changes.files, [
    { path: "a.sh", kind: "changed", added: 0, removed: 0, lines: false, rights: ["644", "755"] },
    { path: "b.txt", kind: "changed", added: 0, removed: 0, lines: false, rights: ["644", "000"] },
  ]);
});

test("empty folders and what programs keep for themselves are no change", async () => {
  const { answer, write, at } = place({ "package.json": "{}", "dist/old.js": "1" });
  assert.equal(await answer(() => {
    fs.mkdirSync(at(".claude/.cc-writes"), { recursive: true });
    write("node_modules/x/index.js", "1");
    write(".git/index", "1");
    write("dist/new.js", "2");
    // Without it `dist` is a folder like any other, but nobody looked into it before.
  }), null);
  const changes = await answer(() => { fs.rmSync(at("package.json")); });
  assert.deepEqual(kinds(changes), { "package.json": "deleted" });
});

test("what is too large, too much or takes too long costs lines, never the answer", async () => {
  const large = place({ "big.txt": "x\n".repeat(50), "a.txt": "1\n" }, { file: 20 });
  assert.deepEqual(kinds(await large.answer(() => { large.write("big.txt", "y\n"); large.write("a.txt", "2\n"); })), { "a.txt": "changed", "big.txt": "changed, no lines" });
  // Those last worked on come first when there is no room for all of them.
  const full = place({ "new.txt": "12345\n", "old.txt": "12345\n" }, { copies: 6 });
  fs.utimesSync(full.at("old.txt"), 1, 1);
  assert.deepEqual(kinds(await full.answer(() => { full.write("new.txt", "a\n"); full.write("old.txt", "a\n"); })), { "new.txt": "changed", "old.txt": "changed, no lines" });
  // A list that stopped says nothing about what is not in it.
  const many = place({ "a.txt": "1", "b.txt": "1", "c.txt": "1", "d.txt": "1" }, { files: 2 });
  await sleep(20);
  const changes = await many.answer(() => { fs.rmSync(many.at("a.txt")); many.write("b.txt", "22"); });
  assert.deepEqual(kinds(changes), { "b.txt": "changed" });
  const late = place({ "a.txt": "1" }, { time: -1 });
  assert.equal(await late.answer(() => late.write("a.txt", "2")), null);
  const shown = place({ "a.txt": "1\n", "b.txt": "1\n" }, { shown: 3 });
  assert.deepEqual(kinds(await shown.answer(() => { shown.write("a.txt", "2\n"); shown.write("b.txt", "2\n"); })), { "a.txt": "changed", "b.txt": "changed, no lines" });
  const lots = place({});
  const listed = await lots.answer(() => { for (let i = 0; i < 205; i += 1) lots.write(`${i}.txt`, "x\n"); });
  assert.deepEqual([listed.files.length, listed.more], [200, 5]);
});

test("a file that changed before it was copied has no lines from before", async () => {
  const { answer, changes, at, folder, write } = place({ "a.txt": "1\n" });
  // As if the copying had not come to it yet.
  const { copy } = changes;
  changes.copy = async (job, over) => { fs.appendFileSync(at("a.txt"), "the answer\n"); await copy.call(changes, job, over); };
  assert.deepEqual(kinds(await answer(() => {})), { "a.txt": "changed, no lines" });
  // Nor one the disk took only half of.
  changes.copy = async (job, over) => { await copy.call(changes, job, over); for (const name of fs.readdirSync(job.place)) fs.truncateSync(path.join(job.place, name), 1); };
  assert.deepEqual(kinds(await answer(() => write("a.txt", "2\n"))), { "a.txt": "changed, no lines" });
  assert.ok(folder);
});

test("copies are made once, go with the file and the day, and only the last folders have any", async () => {
  const { answer, changes, write, dir } = place({ "a.txt": "1\n", "b.txt": "1\n" });
  const [home] = await answer(() => fs.readdirSync(dir)).then(() => fs.readdirSync(dir));
  const copies = () => fs.readdirSync(path.join(dir, home));
  const before = copies();
  await answer(() => write("a.txt", "2\n"), NEXT);
  assert.deepEqual(copies().sort(), before.sort(), "nothing had changed since");
  await answer(() => {}, NEXT);
  assert.deepEqual([copies().length, copies().filter((name) => before.includes(name)).length], [2, 1]);
  for (let i = 0; i < 4; i += 1) changes.finish(changes.begin({ chat: CHAT, turn: NEXT, folder: tempDir() }));
  changes.clean();
  assert.equal(fs.readdirSync(dir).length, 3);
  for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), 1, 1);
  changes.clean();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("on a full disk and in a folder that is another one by then there is no list, and no error", async (t) => {
  const { answer, write, logged, folder, chat } = place({ "a.txt": "1\n" });
  let free;
  const changes = await answer((job) => { write("a.txt", "2\n"); free = fullDisk(t); assert.ok(job); });
  free();
  assert.deepEqual([kinds(changes), logged], [{ "a.txt": "changed, no lines" }, ["ENOSPC"]]);
  assert.equal(await answer(() => { fs.renameSync(folder, `${folder}-old`); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, "other"), "x"); }), null);
  // The chat was deleted meanwhile, and nothing of it comes back.
  const gone = place({ "a.txt": "1\n" });
  assert.deepEqual(kinds(await gone.answer(() => { gone.write("a.txt", "2\n"); fs.rmSync(gone.chat, { recursive: true }); })), { "a.txt": "changed, no lines" });
  assert.ok(!fs.existsSync(gone.chat) && fs.existsSync(chat));
});

test("lines that belong together", () => {
  assert.deepEqual(lineDiff("a\nb\nc\n", "a\nx\nc\n").map(([sign, line]) => sign + line), [" a", "-b", "+x", " c"]);
  assert.deepEqual(lineDiff("a\r\nb\r\n", "a\nb\n").map(([sign]) => sign), [" ", " "], "other line ends are no change of the text");
});

test("over the line: the list with the answer, the lines on request, and nothing that changes a file", async (t) => {
  const { server, browser, folder, project, app, home } = await granted(t);
  for (const name of ["notes.txt", "alt.txt"]) fs.writeFileSync(path.join(project, name), "mine\n");
  const chat = await newChat(server);
  const { turn } = (await browser.send(server, "POST /agent", question(chat, "edit", { project: { id: folder, access: "folder" } }))).frames.at(-1).data;
  assert.deepEqual(kinds(turn.changes), { "alt.txt": "deleted", "new/neu.txt": "added", "notes.txt": "changed" });
  const lines = (index) => server.ask("GET", `/chats/${chat}/turns/${turn.id}/changes/${index}`);
  assert.deepEqual((await lines(2)).json, { path: "notes.txt", kind: "changed", lines: [[" ", "mine"], ["+", "from the answer"]], from: "1 1", cut: false });
  assert.deepEqual((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].changes, turn.changes);
  const before = everything(project);
  for (const way of ["undo", "redo"]) assert.equal((await browser.send(server, `POST /chats/${chat}/turns/${turn.id}/${way}`)).status, 404);
  assert.deepEqual(everything(project), before);
  const gone = await lines(7);
  assert.deepEqual([gone.status, gone.json.code], [404, "changes_gone"]);
  const kept = path.join(app.store.path(chat), "changes", `${turn.id}.json`);
  fs.writeFileSync(kept, "{");
  assert.equal((await lines(2)).json.code, "changes_gone");
  await server.ask("DELETE", `/chats/${chat}`);
  assert.ok(!fs.existsSync(kept) && fs.existsSync(path.join(home, "changes")));
  assert.deepEqual(everything(project), before);
});

test("an answer that is stopped has its list as well, and Stop does not wait for the copies", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  fs.writeFileSync(path.join(app.store.get(chat).folder, "alt.txt"), "x\n");
  let copying = false;
  app.changes.copy = () => { copying = true; return new Promise(() => {}); };
  const asked = question(chat, "edit slow");
  const answer = server.request("POST", "/agent", asked);
  await until(() => answer.text().includes("event: delta"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/stop`, {});
  const { code } = (await answer.finish()).frames.at(-1).data;
  assert.deepEqual([copying, code], [true, "cancelled"]);
  const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.deepEqual(kinds(turns[1].changes), { "alt.txt": "deleted, no lines", "new/neu.txt": "added", "notes.txt": "added" });
});
