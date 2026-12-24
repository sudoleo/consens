/** Taking back what an answer changed in the person's files: only what is still the answer's, only on their click, and back again. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { sumOf } from "../../connect/exchange.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { Undo, begin, entry, overlap, trim } from "../../connect/undo.mjs";
import { fullDisk, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const PICTURE = Buffer.from([0x89, 0x50, 0, 1, 2, 3]);
/** Time enough for every thread: a busy computer must not decide what a test sees. */
const patient = (app) => Object.assign(app.changes.limits, { before: 30_000, after: 30_000 });

/** A project with an answer in it that changed what `answer` says. */
async function answered(t, files, answer, { how = "run", prepare = () => {}, ...options } = {}) {
  const setup = await granted(t, options);
  const { app, project, browser, folder } = setup;
  patient(app);
  const at = (name) => path.join(project, name);
  const write = (name, text) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  for (const [name, text] of Object.entries(files)) write(name, text);
  prepare(at);
  const server = browser.at(setup.server, { access: "folder", id: folder });
  const chat = await newChat(setup.server);
  const ask = async (words, more, id = chat) => (await server.ask("POST", "/agent", question(id, words, more))).frames.at(-1).data.turn;
  const turn = answer && await ask(`${how} ${JSON.stringify(answer)}`);
  const step = (body, one = turn, id = chat) => server.ask("POST", `/agent/chats/${id}/turns/${one.id}/undo`, body);
  return {
    ...setup, server, plain: setup.server, at, write, chat, turn, ask, step,
    read: (name) => { try { return fs.readFileSync(at(name), "utf8"); } catch { return null; } },
    all: () => fs.readdirSync(project, { recursive: true }).sort(),
    back: async (paths, ...more) => (await step({ back: true, ...(paths ? { paths } : {}) }, ...more)).json,
    again: async (paths, ...more) => (await step({ back: false, ...(paths ? { paths } : {}) }, ...more)).json,
    saved: async (id = chat) => (await setup.server.ask("GET", `/bookmarks/${id}/conversation`)).json.turns,
    kept: () => fs.readdirSync(app.store.path(chat, "undo")).filter((name) => !name.endsWith(".json")),
  };
}
const how = ({ files }) => Object.fromEntries(files.map(({ path: name, back, why }) => [name, why || (back ? "back" : "there")]));

test("a whole answer goes back and comes again: changed, new, deleted, a picture and rights", async (t) => {
  let before;
  const { at, read, all, turn: done, back, again, saved, server, app, chat } = await answered(t, { "a.txt": "one\ntwo\n", "old/deep/gone.txt": "gone\n", "run.sh": "x\n", "same.txt": "same", "pic.png": PICTURE },
    { "a.txt": "one\nzwei\n", "new/deep/n.txt": "new\n", "old/deep/gone.txt": null, "run.sh": "y\n", "pic.png": "other" },
    { prepare: (name) => { fs.chmodSync(name("run.sh"), 0o755); before = fs.readdirSync(name("."), { recursive: true }).sort(); } });
  assert.equal(server.hellos.at(-1).undo, 1);
  const after = all();
  assert.ok(done.changes.files.every(({ undo }) => undo), JSON.stringify(done.changes));
  assert.deepEqual(how(await back(null, done)), { "a.txt": "back", "new/deep/n.txt": "back", "old/deep/gone.txt": "back", "pic.png": "back", "run.sh": "back" });
  assert.deepEqual([all(), read("a.txt"), read("old/deep/gone.txt"), read("run.sh")], [before, "one\ntwo\n", "gone\n", "x\n"]);
  assert.ok(fs.readFileSync(at("pic.png")).equals(PICTURE));
  if (process.platform !== "win32") assert.equal(fs.statSync(at("run.sh")).mode & 0o777, 0o755);
  assert.ok((await saved())[0].changes.files.every((file) => file.back));
  // The same click twice, and then the other way.
  assert.deepEqual(how(await back(null, done)), { "a.txt": "back", "new/deep/n.txt": "back", "old/deep/gone.txt": "back", "pic.png": "back", "run.sh": "back" });
  assert.deepEqual(how(await again(null, done)), { "a.txt": "there", "new/deep/n.txt": "there", "old/deep/gone.txt": "there", "pic.png": "there", "run.sh": "there" });
  assert.deepEqual([all(), read("a.txt"), read("new/deep/n.txt"), read("pic.png")], [after, "one\nzwei\n", "new\n", "other"]);
  assert.ok((await saved())[0].changes.files.every((file) => !("back" in file)));
  assert.equal(app.store.get(chat).undoing, undefined);
});

test("one file alone, and what somebody changed since stays or keeps its part", async (t) => {
  const lines = (first, last) => [first, ..."bcdefgh", last, ""].join("\n");
  const { read, write, back, again, at } = await answered(t, { "a.txt": "1", "far.txt": lines("a", "z"), "near.txt": "a\n", "gone.txt": "x" }, { "a.txt": "2", "far.txt": lines("A", "z"), "near.txt": "A\n", "new.txt": "n", "gone.txt": null });
  assert.deepEqual(how(await back(["a.txt"])), { "a.txt": "back" });
  assert.deepEqual([read("a.txt"), read("near.txt")], ["1", "A\n"]);
  write("far.txt", lines("A", "Z"));
  write("near.txt", "mine\n");
  write("new.txt", "n and mine");
  write("gone.txt", "mine");
  assert.deepEqual(how(await back()), { "a.txt": "back", "far.txt": "back", "gone.txt": "changed", "near.txt": "changed", "new.txt": "changed" });
  assert.deepEqual(["far.txt", "near.txt", "new.txt", "gone.txt"].map(read), [lines("a", "Z"), "mine\n", "n and mine", "mine"]);
  // And back again, with what the person did in between.
  write("far.txt", lines("a", "ZZ"));
  assert.deepEqual(how(await again(["far.txt"])), { "far.txt": "there" });
  assert.equal(read("far.txt"), lines("A", "ZZ"));
  fs.rmSync(at("a.txt"));
  assert.deepEqual(how(await again(["a.txt"])), { "a.txt": "changed" });
  assert.equal(read("a.txt"), null);
});

test("two answers after each other: the first goes back without the second", async (t) => {
  const { ask, back, turn, read } = await answered(t, { "a.txt": "1\n2\n3\n4\n5\n", "b.txt": "1\n" }, { "a.txt": "one\n2\n3\n4\n5\n", "b.txt": "2\n" });
  const second = await ask(`run ${JSON.stringify({ "a.txt": "one\n2\n3\n4\nfive\n", "b.txt": "3\n" })}`);
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "b.txt": "changed" });
  assert.deepEqual([read("a.txt"), read("b.txt")], ["1\n2\n3\n4\nfive\n", "3\n"]);
  assert.deepEqual(how(await back(null, second)), { "a.txt": "back", "b.txt": "back" });
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "b.txt": "back" });
  assert.deepEqual([read("a.txt"), read("b.txt")], ["1\n2\n3\n4\n5\n", "1\n"]);
});

test("what cannot go back says so and is never touched", posix, async (t) => {
  const outside = path.join(tempDir(), "outside");
  fs.writeFileSync(outside, "outside");
  const large = Buffer.alloc(11 * 1024 * 1024, "x");
  const { at, turn, back, step, read } = await answered(t, { "a.txt": "1", "CLAUDE.md": "rules", "big.txt": large, "b.txt": "1", "hard.txt": "1" }, { "a.txt": "2", "CLAUDE.md": "new rules", "big.txt": "small", "b.txt": "2", "hard.txt": "2" });
  assert.deepEqual(turn.changes.files.filter(({ undo }) => undo).map((file) => file.path), ["a.txt", "b.txt", "hard.txt"]);
  // Somebody put a link in the place of one, and gave another a second name.
  fs.rmSync(at("b.txt"));
  fs.symlinkSync(outside, at("b.txt"));
  fs.linkSync(at("hard.txt"), path.join(path.dirname(outside), "second"));
  assert.deepEqual(how(await back()), { "CLAUDE.md": "guarded", "a.txt": "back", "b.txt": "link", "big.txt": "large", "hard.txt": "link" });
  assert.deepEqual([read("CLAUDE.md"), read("big.txt"), fs.readFileSync(outside, "utf8"), read("hard.txt")], ["new rules", "small", "outside", "2"]);
  assert.deepEqual((await back(["../outside", "none"])).files, []);
  for (const body of [{}, { back: "yes" }, { back: true, paths: [] }, { back: true, paths: [1] }, { back: true, paths: "a.txt" }]) assert.equal((await step(body)).status, 422);
  assert.equal((await step({ back: true }, { id: "0".repeat(32) })).status, 404);
});

test("only an approved browser takes something back, and only while the chat may work there", async (t) => {
  const setup = await answered(t, { "a.txt": "1" }, { "a.txt": "2" });
  const { app, turn, chat, read, back, step, project, folder, at, plain, browser } = setup;
  const address = `/agent/chats/${chat}/turns/${turn.id}/undo`;
  assert.equal((await browser.send(plain, `POST ${address}`, { back: true }, { key: "0".repeat(32) })).status, 403);
  assert.equal((await plain.ask("POST", address, { back: true })).status, 403);
  assert.equal(read("a.txt"), "2");
  // Another folder lies there by now.
  fs.renameSync(project, `${project}-moved`);
  fs.mkdirSync(project);
  fs.writeFileSync(at("a.txt"), "2");
  assert.deepEqual([(await step({ back: true })).json.code, read("a.txt")], ["folder_gone", "2"]);
  fs.rmSync(project, { recursive: true });
  assert.equal((await step({ back: true })).status, 409);
  fs.renameSync(`${project}-moved`, project);
  app.access.removeFolder(folder);
  assert.deepEqual([(await step({ back: true })).json.code, read("a.txt")], ["access_denied", "2"]);
  assert.equal(await app.access.addFolder(project), "");
  assert.deepEqual(how(await back()), { "a.txt": "back" });
});

test("nothing goes back while an answer works in the folder, and one that comes waits", async (t) => {
  const { app, chat, step, read, ask, back, server: line, plain, turn, project } = await answered(t, { "a.txt": "1" }, { "a.txt": "2" });
  const other = await newChat(plain, { title: "The other one" });
  const running = line.request("POST", "/agent", question(other, "slow"));
  await until(() => app.runs.running.get(other)?.folder);
  const { status, json } = await step({ back: true });
  assert.deepEqual([status, json.code, json.chat, json.title, read("a.txt")], [409, "folder_busy", other, "The other one", "2"]);
  await line.ask("POST", `/agent/chats/${other}/requests/${app.runs.running.get(other).request}/stop`, {});
  await running.finish();
  // A question that comes while files are written begins after that.
  let free;
  const step1 = { chat, folder: project, done: new Promise((resolve) => { free = resolve; }) };
  app.runs.undo.steps.add(step1);
  const next = ask("save {}");
  await sleep(100);
  assert.ok(app.runs.running.get(chat) && !app.runs.running.get(chat).session);
  app.runs.undo.steps.delete(step1);
  free();
  await next;
  // The same click from two pages, and one that wants it the other way.
  const said = await Promise.all([back(null, turn), back(null, turn), step({ back: false }, turn)]);
  assert.deepEqual(said.slice(0, 2).map(how), [{ "a.txt": "back" }, { "a.txt": "back" }]);
  assert.equal(read("a.txt"), "2");
});

test("what another answer or the person did meanwhile is not taken back with it", async (t) => {
  const { app, server, plain, ask, write, back, read } = await answered(t, { "a.txt": "1", "b.txt": "1", "c.txt": "1" }, null);
  // It names each file it edits and runs no command, so the third change was somebody else's.
  const open = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.finish = (...given) => { write("c.txt", "person"); return open(...given); };
  const turn = await ask(`write ${JSON.stringify({ "a.txt": "2" })}`);
  app.runs.changes.finish = open;
  assert.deepEqual([turn.changes.files.map((file) => [file.path, file.undo === true]), how(await back(null, turn))], [[["a.txt", true], ["c.txt", false]], { "a.txt": "back", "c.txt": "shared" }]);
  assert.equal(read("c.txt"), "person");
  // Two answers at once: each takes back what it is known to have edited, and neither what both did.
  const other = await newChat(plain);
  const slow = server.request("POST", "/agent", question(other, "slow"));
  await until(() => app.runs.running.get(other)?.looked);
  const beside = await ask(`write ${JSON.stringify({ "a.txt": "3" })}`);
  const command = await ask(`run ${JSON.stringify({ "b.txt": "3" })}`);
  await server.ask("POST", `/agent/chats/${other}/requests/${app.runs.running.get(other).request}/stop`, {});
  const { data: { saved_answer: { turn: last } } } = (await slow.finish()).frames.at(-1);
  assert.deepEqual([beside, command].map((one) => one.changes.files.map(({ undo }) => undo === true)), [[true], [false]]);
  assert.ok((last?.changes?.files || []).every(({ undo }) => !undo));
});

test("the model hears what was taken back, once, and so does one that only reads about it", async (t) => {
  const { ask, back, again, drivers, turn } = await answered(t, { "a.txt": "1", "b.txt": "1" }, { "a.txt": "2", "b.txt": "2" });
  const heard = (id = "claude") => drivers[id].log.at(-1).text;
  await ask("hi there");
  assert.ok(!heard().includes("taken_back_"));
  await back(["a.txt"], turn);
  await ask("and now");
  assert.match(heard(), /^and now\n\n<taken_back_\w+>\n.*\nYour changes to these files for the message "run .*" were taken back\. The files no longer have them:\n- a\.txt\n<\/taken_back_\w+>$/);
  await ask("and again");
  assert.ok(!heard().includes("taken_back_"));
  // Back and forth between two questions is nothing new.
  await again(["a.txt"], turn);
  await back(["a.txt"], turn);
  await ask("still");
  assert.ok(!heard().includes("taken_back_"));
  await again(["a.txt"], turn);
  await back(["b.txt"], turn);
  await ask("the other model", { model_id: "plan:chatgpt:gpt-test" });
  assert.ok(heard("chatgpt").includes("[The person took back these changes of the answer afterwards; the files no longer have them: b.txt]"));
  assert.ok(!heard("chatgpt").includes("taken_back_"));
  await ask("back to the first");
  assert.match(heard(), /no longer have them:\n- b\.txt\nYour changes .* are there again now:\n- a\.txt\n/);
});

test("an answer that never read it does not count as told", async (t) => {
  const { ask, back, drivers, turn, server, chat } = await answered(t, { "a.txt": "1" }, { "a.txt": "2" });
  await back(null, turn);
  await server.ask("POST", "/agent", question(chat, "limit"));
  await ask("now");
  assert.match(drivers.claude.log.at(-1).text, /- a\.txt/);
});

test("a folder nobody may write in keeps its file, the others go back, and the way back stays", posix, async (t) => {
  const { read, back, turn, at, all, app, chat } = await answered(t, { "a.txt": "1", "sub/b.txt": "1" }, { "a.txt": "2", "sub/b.txt": "2" });
  const files = all();
  fs.chmodSync(at("sub"), 0o500);
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "sub/b.txt": "denied" });
  fs.chmodSync(at("sub"), 0o700);
  assert.deepEqual([read("sub/b.txt"), all(), app.store.get(chat).undoing], ["2", files, undefined]);
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "sub/b.txt": "back" });
});

test("a name that only got other letters goes back to its old ones", { skip: process.platform !== "darwin" }, async (t) => {
  const setup = await answered(t, { "Readme.txt": "1" }, { "Readme.txt": null, "README.txt": "1" });
  assert.deepEqual(setup.turn.changes.files.map(({ path: name, kind }) => [name, kind]), [["README.txt", "added"], ["Readme.txt", "deleted"]]);
  assert.deepEqual(how(await setup.back()), { "README.txt": "back", "Readme.txt": "back" });
  assert.deepEqual(setup.all(), ["Readme.txt"]);
  assert.deepEqual(how(await setup.again()), { "README.txt": "there", "Readme.txt": "there" });
  assert.deepEqual(setup.all(), ["README.txt"]);
});

test("a deleted chat takes its versions along, a branch has none", async (t) => {
  const { app, server, chat, back, turn, step } = await answered(t, { "a.txt": "1" }, { "a.txt": "2" });
  await back(null, turn);
  const { json: { chat_id: branch } } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  const [copied] = app.store.turnsAfter(branch, 0);
  assert.deepEqual([copied.changes.files[0].back, "undo" in copied.changes.files[0]], [true, false]);
  assert.equal((await step({ back: false }, turn, branch)).status, 404);
  await server.ask("DELETE", `/chats/${chat}`);
  assert.equal(fs.existsSync(app.store.path(chat)), false);
});

/** A chat with one answer, without a program around it. */
function alone(files) {
  const dir = tempDir();
  const folder = path.join(dir, "project");
  fs.mkdirSync(folder);
  const turn = "f".repeat(32);
  const version = (words) => (words === null ? null : { bytes: Buffer.from(words), sum: sumOf(Buffer.from(words)), mode: 0o644 });
  const store = new ChatStore(path.join(dir, "account"));
  const { id } = store.create({ title: "one" });
  fs.mkdirSync(store.path(id, "undo"));
  begin(store.path(id, "undo"), turn, { folder, at: identityOf(folder), dirs: ["new"], files: Object.entries(files).map(([name, [before, after]]) => {
    if (after !== null) { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), after); fs.chmodSync(path.join(folder, name), 0o644); }
    return entry(store.path(id, "undo"), turn, { path: name, before: version(before), after: version(after) });
  }) });
  store.saveTurn({ id: turn, chat_id: id, position: 1, question: "q", status: "completed", assistant_response: "a", changes: { files: Object.keys(files).map((name) => ({ path: name, undo: true })), more: 0 } });
  store.save({ ...store.get(id), turn_count: 1, turns: [turn] });
  const open = (from = new ChatStore(path.join(dir, "account"))) => ({ store: from, undo: new Undo({ store: from, place: () => folder, busy: () => null }) });
  const read = (name) => { try { return fs.readFileSync(path.join(folder, name), "utf8"); } catch { return null; } };
  return { folder, id, turn, open, read, all: () => fs.readdirSync(folder, { recursive: true }).sort() };
}

test("cut off at any step, each file is whole, and chat, record and folder say the same after the next start", posix, async (t) => {
  const files = { "a.txt": ["1", "2"], "gone.txt": ["1", null], "new/n.txt": [null, "2"] };
  const steps = ["openSync", "writeFileSync", "fchmodSync", "fsyncSync", "renameSync", "linkSync", "unlinkSync", "rmSync", "rmdirSync", "mkdirSync"];
  const kept = Object.fromEntries(steps.map((name) => [name, fs[name]]));
  t.after(() => Object.assign(fs, kept));
  // The program ends here, not the computer: waiting for the disk would only take time.
  const real = { ...kept, fsyncSync() {} };
  Object.assign(fs, real);
  let ends = 0;
  for (const back of [true, false]) {
    for (let count = 1, dead = true; dead; count += 1) {
      const { folder, id, turn, open, read, all } = alone(files);
      const first = open();
      if (!back) await first.undo.step(id, turn, { back: true });
      dead = false;
      let left = count;
      for (const name of steps) {
        fs[name] = (...args) => {
          if (dead) throw Object.assign(new Error("dead"), { code: "DEAD" });
          const done = real[name](...args);
          left -= 1;
          dead = left === 0;
          return done;
        };
      }
      await first.undo.step(id, turn, { back }).catch(() => {});
      Object.assign(fs, real);
      ends += Number(dead);
      const { store, undo } = open();
      undo.recover();
      const at = `${back ? "back" : "again"}, step ${count}`;
      assert.equal(store.get(id).undoing, undefined, at);
      const record = undo.record(id, turn);
      assert.equal(record.doing, undefined, at);
      const said = store.findTurn(id, turn).changes.files;
      for (const [index, [name, [before, after]]] of Object.entries(files).entries()) {
        const isBack = Boolean(record.files[index].back);
        assert.equal(read(name), isBack ? before : after, `${name}, ${at}`);
        assert.equal(Boolean(said[index].back), isBack, `${name} on the page, ${at}`);
      }
      assert.ok(!all().some((name) => path.basename(name).startsWith(".consens-")), at);
      // Nothing is lost for it: the same click goes on.
      assert.deepEqual(new Set((await undo.step(id, turn, { back })).map((file) => `${file.back} ${file.why}`)), new Set([`${back} undefined`]), at);
      assert.deepEqual(all(), back ? ["a.txt", "gone.txt"] : ["a.txt", "new", "new/n.txt"], at);
      fs.rmSync(folder, { recursive: true });
    }
  }
  t.diagnostic(`${ends} ends`);
  assert.ok(ends > 60, `only ${ends}`);
});

test("a disk that gets full in the middle leaves whole files, and the click works later", posix, async (t) => {
  const { id, turn, open, read, all } = alone({ "a.txt": ["1", "2"], "b.txt": ["1", "2"] });
  const { undo } = open();
  const { linkSync } = fs;
  let free;
  // From the second file on.
  let links = 0;
  t.after(() => { fs.linkSync = linkSync; });
  fs.linkSync = (...args) => { links += 1; const done = linkSync(...args); if (links === 1) free = fullDisk(t); return done; };
  await undo.step(id, turn, { back: true }).catch(({ code }) => assert.equal(code, "ENOSPC"));
  free();
  fs.linkSync = linkSync;
  undo.recover();
  assert.deepEqual([read("a.txt"), read("b.txt"), all()], ["1", "2", ["a.txt", "b.txt"]]);
  assert.deepEqual(undo.record(id, turn).files.map(({ back }) => Boolean(back)), [true, false]);
  assert.deepEqual(how({ files: await undo.step(id, turn, { back: true }) }), { "a.txt": "back", "b.txt": "back" });
});

test("the versions of a chat have an end, the oldest first", () => {
  const dir = tempDir();
  const put = (turn, size, at) => { const file = path.join(dir, `${turn.repeat(32)}.${"0".repeat(63)}${turn}`); fs.writeFileSync(file, Buffer.alloc(size)); fs.utimesSync(file, at, at); };
  put("a", 60, 100);
  put("b", 60, 200);
  put("c", 60, 300);
  fs.writeFileSync(path.join(dir, `${"a".repeat(32)}.json`), "{}");
  trim(dir, "", 130);
  assert.deepEqual(fs.readdirSync(dir).map((name) => name[0] + name.length), ["a37", "b97", "c97"]);
  trim(dir, "b".repeat(32), 10);
  assert.deepEqual(fs.readdirSync(dir).map((name) => name[0] + name.length), ["a37", "b97"]);
  assert.deepEqual([overlap("/a", "/a/b"), overlap("/a/b", "/a"), overlap("/a", "/ab"), overlap("", "/a")], [true, true, false, false]);
});
