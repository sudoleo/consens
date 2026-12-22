/** Taking changes back beside a person who goes on working, a disk that fails and a folder that is not the same any more. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { identityOf, sameFolder } from "../../connect/identity.mjs";
import { Undo } from "../../connect/undo.mjs";
import { App } from "../../connect/app.mjs";
import { computer, granted, newChat, question, tempDir } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const [CHAT, TURN] = ["a".repeat(32), "b".repeat(32)];

function place(files, options = {}) {
  const [folder, dir] = [tempDir(), tempDir()];
  const at = (name) => path.join(folder, name);
  const write = (name, text) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const undo = new Undo({ dir, ...options });
  return {
    folder, dir, undo, write, at,
    read: (name) => fs.readFileSync(at(name), "utf8"),
    async answer(change, more = {}) {
      const job = await undo.begin({ chat: CHAT, turn: TURN, folder, ...more });
      await change(job);
      return undo.finish(job);
    },
  };
}
const back = (undo, again = false) => undo.apply(CHAT, TURN, again, undo.record(CHAT, TURN)?.files.map((file) => file.path.split(path.sep).join("/")));
const kinds = (changes) => Object.fromEntries(changes.files.map(({ path: name, kind, kept }) => [name, kept ? `${kind} ${kept}` : kind]));
const failing = (check) => (error) => { assert.equal(error.code, "undo_failed", error.stack); check(error.changes); return true; };
/** Replaces one function of `fs` until the test ends. */
function instead(t, name, make) {
  const real = fs[name];
  fs[name] = make(real);
  if (real.native) fs[name].native = real.native;
  const restore = () => { fs[name] = real; };
  t.after(restore);
  return restore;
}
const broken = (code = "EIO") => Object.assign(new Error(code), { code });

test("what an editor saves at the very last moment stays, whether the file is replaced or goes", async (t) => {
  for (const kind of ["replaced", "gone"]) {
    const { undo, write, at, read, folder, answer } = place(kind === "gone" ? {} : { "a.txt": "one\n" });
    await answer(() => write("a.txt", "answer\n"));
    const restore = instead(t, "renameSync", (real) => (from, to) => {
      if (path.basename(from) === "a.txt") {
        fs.writeFileSync(at("a.tmp"), "saved just now\n");
        real(at("a.tmp"), at("a.txt"));
      }
      return real(from, to);
    });
    assert.deepEqual(kinds(back(undo)), { "a.txt": `${kind === "gone" ? "added" : "changed"} newer` });
    restore();
    assert.deepEqual([read("a.txt"), fs.readdirSync(folder)], ["saved just now\n", ["a.txt"]]);
  }
});

test("an editor that still writes into the file that was moved aside keeps what it wrote", posix, async (t) => {
  const { undo, write, at, read, answer } = place({ "a.txt": "one\n" });
  await answer(() => write("a.txt", "answer\n"));
  const handle = fs.openSync(at("a.txt"), "r+");
  const restore = instead(t, "linkSync", (real) => (from, to) => { real(from, to); if (path.basename(to) === "a.txt") fs.writeSync(handle, "still typing\n", 0); });
  assert.deepEqual(kinds(back(undo)), { "a.txt": "changed newer" });
  restore();
  fs.closeSync(handle);
  assert.equal(read("a.txt"), "still typing\n");
});

test("nothing goes while the other half of a renamed file cannot come", async (t) => {
  const { undo, at, read, folder, answer } = place({ "A.txt": "mine\n" });
  await answer(() => { fs.renameSync(at("A.txt"), at("x.tmp")); fs.renameSync(at("x.tmp"), at("b.txt")); });
  const restore = instead(t, "writeSync", () => () => { throw broken(); });
  assert.throws(() => back(undo), failing((changes) => assert.deepEqual([changes.undo, changes.files.some(({ kept }) => kept === "failed")], ["ready", true])));
  restore();
  assert.deepEqual([fs.readdirSync(folder), read("b.txt")], [["b.txt"], "mine\n"]);
  assert.equal(back(undo).undo, "undone");
  assert.deepEqual(fs.readdirSync(folder), ["A.txt"]);
});

test("bringing back touches only what really went back", async () => {
  const { undo, write, at, read, answer } = place({ "a.txt": "one\n", "b.txt": "one\n" });
  await answer(() => { fs.rmSync(at("a.txt")); write("b.txt", "two\n"); });
  write("a.txt", "written anew\n");
  assert.deepEqual(kinds(back(undo)), { "a.txt": "deleted newer", "b.txt": "changed" });
  // The same as before the answer, but by the person's own hand.
  write("a.txt", "one\n");
  assert.equal(back(new Undo({ dir: undo.dir }), true).undo, "ready");
  assert.deepEqual([read("a.txt"), read("b.txt")], ["one\n", "two\n"]);
});

test("without a word on the disk about the end nobody says it worked, and the files say how they stand", async (t) => {
  for (const code of ["EIO", "ENOSPC"]) {
    const { undo, dir, write, read, answer } = place({ "a.txt": "one\n" });
    const changes = await answer(() => write("a.txt", "two\n"));
    const restore = instead(t, "renameSync", (real) => (from, to) => { if (String(to).endsWith(".done")) throw broken(code); return real(from, to); });
    assert.throws(() => back(undo), failing(({ undo: state }) => assert.equal(state, "undone")));
    restore();
    assert.equal(read("a.txt"), "one\n");
    const turn = { id: TURN, chat_id: CHAT, changes };
    const next = new Undo({ dir });
    assert.equal(next.shown(turn).changes.undo, "undone", "also for the one who reads it later");
    assert.equal(back(next).undo, "undone");
    assert.equal(back(next, true).undo, "ready");
    assert.equal(read("a.txt"), "two\n");
  }
});

test("a file that could not be put back is there again with the next click", async (t) => {
  const { undo, write, read, answer, folder } = place({ "a.txt": "one\n" });
  await answer(() => write("a.txt", "two\n"));
  const restore = [instead(t, "linkSync", () => () => { throw broken(); }), instead(t, "copyFileSync", () => () => { throw broken(); })];
  assert.throws(() => back(undo), failing((changes) => assert.deepEqual([changes.undo, kinds(changes)], ["ready", { "a.txt": "changed failed" }])));
  restore.forEach((again) => again());
  assert.equal(back(undo).undo, "undone");
  assert.deepEqual([fs.readdirSync(folder), read("a.txt")], [["a.txt"], "one\n"]);
});

test("a file the disk said nothing about is no change", async (t) => {
  for (const moment of ["before", "after"]) {
    const { undo, write, at, read, answer } = place({ keep: "mine\n", "a.txt": "one\n" });
    const blind = () => instead(t, "lstatSync", (real) => (file, ...rest) => { if (file === at("keep")) throw broken(); return real(file, ...rest); });
    let restore = moment === "before" ? blind() : null;
    const changes = await answer(() => { restore?.(); write("a.txt", "two\n"); restore = moment === "after" ? blind() : null; });
    restore?.();
    assert.deepEqual(kinds(changes), { "a.txt": "changed" }, moment);
    back(undo);
    assert.equal(read("keep"), "mine\n");
  }
});

test("rights somebody changed since are theirs, and a file with a second name stays out of it", posix, async () => {
  const { undo, write, at, read, answer } = place({ "one.txt": "same\n", "c.txt": "c\n" });
  fs.linkSync(at("one.txt"), at("two.txt"));
  const changes = await answer(() => { write("new.sh", "new\n"); fs.rmSync(at("two.txt")); write("c.txt", "d\n"); fs.linkSync(at("c.txt"), at("c2.txt")); });
  assert.deepEqual(kinds(changes), { "c.txt": "changed linked", "c2.txt": "added linked", "new.sh": "added", "two.txt": "deleted linked" });
  fs.chmodSync(at("new.sh"), 0o700);
  const undone = back(undo);
  assert.deepEqual([kinds(undone)["new.sh"], fs.statSync(at("new.sh")).mode & 0o777, read("c.txt"), fs.existsSync(at("two.txt"))], ["added newer", 0o700, "d\n", false]);
});

test("only files the person has seen can be named", async (t) => {
  const { server, app, browser, folder, project } = await granted(t);
  const chat = await newChat(server);
  const { ask } = app.runs;
  app.runs.ask = async function writing(run, where) {
    for (let index = 0; index < 201; index += 1) fs.writeFileSync(path.join(where, `f${String(index).padStart(3, "0")}.txt`), "x");
    return ask.call(this, run, where);
  };
  const { turn } = (await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }))).frames.at(-1).data;
  assert.deepEqual([turn.changes.files.length, turn.changes.more], [200, 1]);
  const send = (also) => browser.send(server, `POST /chats/${chat}/turns/${turn.id}/undo`, { also });
  assert.equal((await send(["f200.txt"])).status, 422);
  assert.equal((await send(["f199.txt"])).status, 200);
  assert.deepEqual([fs.existsSync(path.join(project, "f200.txt")), fs.existsSync(path.join(project, "f199.txt"))], [true, false]);
});

test("only other line ends are a change without lines", async () => {
  const { undo, write, answer } = place({ "a.txt": "one\r\ntwo\r\n" });
  const changes = await answer(() => write("a.txt", "one\ntwo\n"));
  assert.deepEqual([changes.files[0].kind, changes.files[0].lines, undo.diff(CHAT, TURN, 0)], ["changed", false, null]);
});

test("another folder at the same place is none of the answer's, whatever lies in it", async () => {
  const exchange = (folder) => { fs.renameSync(folder, `${folder}-old`); fs.mkdirSync(folder); };
  // With `only` as well: what this program wrote itself outside of an answer.
  for (const more of [{}, { only: ["a.txt"] }]) {
    const one = place({});
    const changes = await one.answer((job) => { one.write("a.txt", "same\n"); one.undo.wrote(job, [{ path: one.at("a.txt"), was: null, text: "same\n" }]); }, more);
    assert.equal(changes.undo, "ready");
    exchange(one.folder);
    one.write("a.txt", "same\n");
    assert.equal(back(one.undo), null);
    one.undo.resume(() => true);
    assert.equal(one.read("a.txt"), "same\n");
    // Back at its place it goes on.
    fs.renameSync(one.folder, `${one.folder}-other`);
    fs.renameSync(`${one.folder}-old`, one.folder);
    assert.equal(back(one.undo).undo, "undone");
    assert.equal(fs.existsSync(one.at("a.txt")), false);
    exchange(one.folder);
    assert.equal(back(one.undo, true), null, "nor is anything brought back into it");
    assert.deepEqual(fs.readdirSync(one.folder), []);

    const two = place({ "a.txt": "one\n" });
    assert.equal(await two.answer(() => { exchange(two.folder); two.write("a.txt", "other\n"); }, more), null, "exchanged while it was worked in");
    assert.deepEqual(two.undo.records(), []);
  }
});

test("a crash in the middle is not brought to its end in another folder", async (t) => {
  const { undo, dir, folder, write, read, answer } = place({ "a.txt": "one\n" });
  await answer(() => write("a.txt", "two\n"));
  const restore = instead(t, "linkSync", () => () => { throw new Error("killed"); });
  const copy = instead(t, "copyFileSync", () => () => { throw new Error("killed"); });
  assert.throws(() => back(undo));
  restore();
  copy();
  fs.renameSync(folder, `${folder}-old`);
  fs.mkdirSync(folder);
  write("a.txt", "two\n");
  const next = new Undo({ dir });
  next.resume(() => true);
  assert.equal(read("a.txt"), "two\n");
  fs.renameSync(folder, `${folder}-other`);
  fs.renameSync(`${folder}-old`, folder);
  next.resume(() => true);
  assert.equal(read("a.txt"), "one\n");
});

test("which folder it is", () => {
  const folder = tempDir();
  const before = identityOf(folder);
  fs.writeFileSync(path.join(folder, "a"), "a");
  assert.ok(before && sameFolder(before, identityOf(folder)), "also after the first file in it");
  fs.renameSync(folder, `${folder}-moved`);
  assert.ok(sameFolder(before, identityOf(`${folder}-moved`)));
  fs.mkdirSync(folder);
  assert.ok(!sameFolder(before, identityOf(folder)));
  fs.renameSync(`${folder}-moved`, path.join(folder, "back"));
  assert.ok(!sameFolder("", "") && !sameFolder("1 2", "2 2") && sameFolder("1 2 ?", "1 2") && sameFolder("1 2 ?", "1 3 ?") && !sameFolder("1 2 ?", "1 3"));
});

test("a copy that cannot be read keeps nothing from starting, and is still there later", posix, async (t) => {
  const { app, server, home } = await computer(t);
  const chat = await newChat(server);
  const { turn } = (await server.ask("POST", "/agent", question(chat, "edit"))).frames.at(-1).data;
  const file = app.undo.recordFile(chat, turn.id);
  await app.stop();
  fs.chmodSync(file, 0);
  t.after(() => fs.chmodSync(file, 0o600));
  const next = await computer(t, { home, server });
  assert.ok(next.app instanceof App && next.app.link.up);
  assert.ok(fs.existsSync(file));
  next.app.undo.clean();
  assert.ok(fs.existsSync(file), "it may be readable again tomorrow");
  fs.chmodSync(file, 0o600);
  assert.equal((await server.ask("POST", `/chats/${chat}/turns/${turn.id}/undo`, {})).json.changes.undo, "undone");
});
