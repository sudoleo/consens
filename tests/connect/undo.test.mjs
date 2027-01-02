/** Taking back what an answer changed in the person's files: only what is still the answer's, only on their click, and back again. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { TOOL_FIELD_LIMIT, clip } from "../../connect/answer.mjs";
import { LIMITS } from "../../connect/changes.mjs";
import { sumOf } from "../../connect/exchange.mjs";
import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { Writer } from "../../connect/frames.mjs";
import { Runs } from "../../connect/runs.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { Undo, begin, entry, overlap, trim } from "../../connect/undo.mjs";
import { FakeServer, Painter, computer, fullDisk, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const PICTURE = Buffer.from([0x89, 0x50, 0, 1, 2, 3]);

/** A project with an answer in it that changed what `answer` says. */
async function answered(t, files, answer, { how = "run", prepare = () => {}, ...options } = {}) {
  const setup = await granted(t, options);
  const { app, project, browser, folder } = setup;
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

test("interrupted undo keeps mixed line endings, unstaged edits, mode and Git index through recovery and redo", posix, async (t) => {
  const name = "mixed.txt";
  const { app, project, at, chat, ask, write } = await answered(t, {}, null);
  const git = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "core.filemode=true", ...args], { cwd: project, stdio: "pipe" });
  git("init", "-qb", "main");
  const original = "\uFEFFfirst\r\nsecond\nthird\r\nfourth\nold\r\nsixth\nlast";
  write(name, original);
  fs.chmodSync(at(name), 0o644);
  git("add", name);
  git("commit", "-qm", "base");
  const staged = original.replace("first", "staged");
  write(name, staged);
  git("add", name);
  const before = staged.replace("second", "unstaged");
  write(name, before);
  const index = git("ls-files", "--stage", "--", name);
  const agent = before.replace("old\r\n", "agent\n");
  const turn = await ask(edit({ [name]: agent }));
  const manual = (text) => text.replace("last", "later");
  write(name, manual(agent));
  fs.chmodSync(at(name), 0o755);
  const check = (text) => {
    assert.deepEqual(fs.readFileSync(at(name)), Buffer.from(manual(text)));
    assert.equal(fs.statSync(at(name)).mode & 0o777, 0o755);
    assert.deepEqual(git("ls-files", "--stage", "--", name), index);
    assert.deepEqual(git("show", `:${name}`), Buffer.from(staged));
  };
  check(agent);
  // Stop after exchanging the file, before the journal records the result.
  const open = () => new Undo({ store: new ChatStore(path.dirname(app.store.dir)), place: () => project, busy: () => null });
  const first = open();
  first.became = () => { throw new Error("interrupted"); };
  await assert.rejects(first.step(chat, turn.id, { back: true }), /interrupted/);
  assert.equal(first.record(chat, turn.id).doing.path, name);
  check(before);
  const next = open();
  next.recover();
  assert.equal(next.store.get(chat).undoing, undefined);
  for (const back of [true, false, true]) {
    assert.deepEqual(await next.step(chat, turn.id, { back }), [{ path: name, back }]);
    check(back ? before : agent);
  }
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

// Exercise attribution independently of admission. Even if concurrent writers get through,
// undo must still protect shared files.
function simultaneous(app) {
  app.runs.folderBusy = () => false;
}

test("what another answer or the person did meanwhile is not taken back with it", async (t) => {
  const { app, server, plain, ask, write, back, read } = await answered(t, { "a.txt": "1", "b.txt": "1", "c.txt": "1" }, null);
  // It names each file it edits and runs no command, so the third change was somebody else's.
  const open = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.finish = (...given) => { write("c.txt", "person"); return open(...given); };
  const turn = await ask(`write ${JSON.stringify({ "a.txt": "2" })}`);
  app.runs.changes.finish = open;
  assert.deepEqual([turn.changes.files.map((file) => [file.path, file.undo === true]), how(await back(null, turn))], [[["a.txt", true], ["c.txt", false]], { "a.txt": "back", "c.txt": "shared" }]);
  assert.equal(read("c.txt"), "person");
  simultaneous(app);
  // Two answers at once: each takes back what it is known to have edited, and neither what both did.
  const other = await newChat(plain);
  // The overlap lasts until Stop, even if the two writes take longer than a timed answer.
  const slow = server.request("POST", "/agent", question(other, "hush"));
  await until(() => app.runs.running.get(other)?.looked);
  const beside = await ask(`write ${JSON.stringify({ "a.txt": "3" })}`);
  const command = await ask(`run ${JSON.stringify({ "b.txt": "3" })}`);
  await server.ask("POST", `/agent/chats/${other}/requests/${app.runs.running.get(other).request}/stop`, {});
  const { data: { saved_answer: { turn: last } } } = (await slow.finish()).frames.at(-1);
  assert.deepEqual([beside, command].map((one) => one.changes.files.map(({ undo }) => undo === true)), [[true], [false]]);
  assert.ok((last?.changes?.files || []).every(({ undo }) => !undo));
});

const calls = (...list) => `use ${JSON.stringify(list)}`;
const part = (task) => ({ tasks: [{ title: "Part", task }] });
const edit = (files) => `write ${JSON.stringify(files)}`;

test("a queued writer starts from the external save that a stopped answer cannot take back", async (t) => {
  const { app, plain, server, chat, write, read, back, again } = await answered(t, { "notes.txt": "original\n" }, null);
  const other = await newChat(plain);
  const body = question(other, "edit hush");
  const first = server.request("POST", "/agent", body);
  await until(() => app.runs.running.get(other)?.changing?.marks.has("notes.txt"));
  const second = server.request("POST", "/agent", question(chat, edit({ "notes.txt": "second\n" })));
  await until(() => second.text().includes('"short":"folder"'));
  write("notes.txt", "external\n");
  await server.ask("POST", `/agent/chats/${other}/requests/${body.client_request_id}/stop`, {});
  const stopped = (await first.finish()).frames.at(-1).data.saved_answer.turn;
  const done = (await second.finish()).frames.at(-1).data.turn;
  assert.equal(stopped.changes.files.find(file => file.path === "notes.txt").unsure, true);
  assert.deepEqual(done.changes.files.map(file => [file.path, file.undo]), [["notes.txt", true]]);
  assert.deepEqual(how(await back(null, done)), { "notes.txt": "back" });
  assert.deepEqual(how(await back(null, stopped, other)), { "notes.txt": "shared", "new/neu.txt": "back" });
  assert.equal(read("notes.txt"), "external\n");
  assert.deepEqual(how(await again(null, done)), { "notes.txt": "there" });
  assert.equal(read("notes.txt"), "second\n");
});

test("two chats edit one file and their own: stopping one and taking both back leaves the shared and later work", async (t) => {
  const { app, plain, server, ask, write, read, saved, back, again } = await answered(t, { "notes.txt": "original\n" }, null);
  simultaneous(app);
  const other = await newChat(plain);
  const slow = server.request("POST", "/agent", question(other, "edit hush"));
  await until(() => read("notes.txt") === "original\nfrom the answer\n");
  const together = read("notes.txt") + "second\n";
  const done = await ask(edit({ "notes.txt": together, "mine.txt": "mine\n" }));
  await server.ask("POST", `/agent/chats/${other}/requests/${app.runs.running.get(other).request}/stop`, {});
  const { data: { saved_answer: { turn: stopped } } } = (await slow.finish()).frames.at(-1);
  const own = (turn) => turn.changes.files.filter(({ undo }) => undo).map(({ path }) => path);
  assert.deepEqual([own(done), own(stopped)], [["mine.txt"], ["new/neu.txt"]]);
  for (const turn of [done, stopped, (await saved(other))[0]]) {
    const shared = turn.changes.files.find(({ path }) => path === "notes.txt");
    assert.deepEqual([shared.unsure, shared.other, shared.undo], [true, undefined, undefined]);
  }
  assert.equal(stopped.changes.files.find(({ path }) => path === "mine.txt").other, true);
  write("notes.txt", together + "external\n");
  assert.deepEqual(how(await back(["notes.txt"], done)), { "notes.txt": "shared" });
  assert.equal(how(await back(null, stopped, other))["notes.txt"], "shared");
  assert.equal(how(await back(null, done))["notes.txt"], "shared");
  assert.deepEqual([read("mine.txt"), read("new/neu.txt"), read("notes.txt")], [null, null, together + "external\n"]);
  await again(null, stopped, other);
  assert.deepEqual([read("new/neu.txt"), read("notes.txt")], ["new\n", together + "external\n"]);
});

test("a full activity list keeps unfinished and failed writes as evidence against sole authorship", () => {
  const turn = { agent_activity: Array.from({ length: 400 }, (_, i) => ({ id: "kept-" + i, kind: "tool" })) };
  const writer = new Writer({ turn, record() {} });
  const runs = Object.create(Runs.prototype);
  const folder = process.cwd();
  const run = { folder, others: new Set([{ folder, turn, writer }]) };
  for (const name of ["edit", "write"]) {
    writer.tool({ id: name, name, path: name + ".txt", state: "running" });
    assert.ok(runs.shared(run).shared.has(name + ".txt"));
    writer.tool({ id: name, name, state: "failed" });
    assert.ok(runs.shared(run).shared.has(name + ".txt"));
  }
  assert.equal(turn.agent_activity.length, 400);
  assert.deepEqual([...runs.edited({ turn })], []);
});

for (const full of [false, true]) test(`a competing command cannot claim a file or let an overlapping edit take it back${full ? " with a full activity list" : ""}`, async (t) => {
  const { app, plain, server, ask, read, back } = await answered(t, { "notes.txt": "start\n" }, null);
  const other = await newChat(plain);
  simultaneous(app);
  const original = app.runs.ask.bind(app.runs);
  const wait = Promise.withResolvers(), reported = Promise.withResolvers();
  t.after(() => wait.resolve());
  app.runs.ask = async (run, ...args) => {
    if (full && run.chat === other) {
      for (let i = 0; i < 400; i++) run.turn.agent_activity.push({ id: "kept-" + i, kind: "tool" });
    }
    const result = await original(run, ...args);
    if (run.chat === other) {
      reported.resolve(run.writer.unsaved.size);
      await wait.promise;
    }
    return result;
  };
  const running = server.request("POST", "/agent", question(other, 'run {"notes.txt":"command"}'));
  assert.equal(Boolean(await reported.promise), full);
  assert.equal(read("notes.txt"), "command");
  const turn = await ask(edit({ "notes.txt": "command and edit", "own.txt": "mine" }));
  wait.resolve();
  const command = (await running.finish()).frames.at(-1).data.turn;
  for (const one of [turn, command]) assert.equal(one.changes.files.find(({ path }) => path === "notes.txt").unsure, true);
  assert.deepEqual(how(await back(null, turn)), { "notes.txt": "shared", "own.txt": "back" });
  assert.equal(how(await back(null, command, other))["notes.txt"], "shared");
  assert.equal(read("notes.txt"), "command and edit");
});

const patchBody = "--- old/src/notes.txt\n+++ new/src/notes.txt\n@@ -1 +1,2 @@\n before\n+B\nEOF";
const perlList = String.raw`perl -pi -e 's/before/before\nB/' src/{notes.txt,other.txt}`;
for (const [name, command, mine = "mine.txt", keepMine = false] of [
  ["src/notes.txt", "cat > first.txt <<'EOF'\n" + "long output\n".repeat(200) + "EOF\necho B >> src/notes.txt"],
  ["my dir/notes.txt", "echo B >> 'my dir/notes.txt'"],
  ["app/[id]/page.tsx", `node -e "fs.appendFileSync('app/[id]/page.tsx','B')"`],
  ["my dir/notes.txt", `python3 -c "open('my dir/notes.txt','a').write('B')"`],
  ["my dir/notes.txt", `bash -c "echo B >> 'my dir/notes.txt'"`],
  ["my dir/notes.txt", "python3 - <<'EOF'\nopen('my dir/notes.txt','a').write('B')\nEOF"],
  ["my dir/notes.txt", "# don't stop\necho B >> 'my dir/notes.txt'"],
  ["app/users.$id.tsx", "echo B >> app/users.\\$id.tsx"],
  ["app/users.$id.tsx", 'echo B >> "app/users.\\$id.tsx"'],
  ["app/my dir/notes.txt", `cd app && python3 -c "open('my dir/notes.txt','a').write('B')"`, "app/other/notes.txt"],
  ["app/routes/[id]/page.tsx", `cd app && node -e "fs.appendFileSync('routes/[id]/page.tsx','B')"`, "app/routes/[slug]/page.tsx"],
  ["app/O'Brien/a.txt", String.raw`node -e "fs.appendFileSync('app/O\'Brien/a.txt','B')"`, "app/other/a.txt"],
  ["app/other/a.js", `node -e "fs.appendFileSync('app/other/a.js','B')"`, "app/src/a.js"],
  ["extra.js", `node -e "fs.appendFileSync('extra.js','B')"`, "a.js"],
  ["src/notes.txt", "git apply <<'EOF'\n--- a/src/notes.txt\n+++ b/src/notes.txt\n@@ -1 +1,2 @@\n before\n+B\nEOF", "other/notes.txt", true],
  ["notes.txt", "patch -p1 <<'EOF'\n--- old/notes.txt\n+++ new/notes.txt\n@@ -1 +1,2 @@\n before\n+B\nEOF", "mine.txt", true],
  ["src/notes.txt", "sed -i 's/before/before B/' src/{notes.txt,other.txt}", "lib/notes.txt", true],
  ["src/notes.txt", "sed -i 's/before/before B/' src/{other.txt,notes.txt}", "lib/notes.txt", true],
  ["src/notes.txt", String.raw`printf '%s\n' '--- a/src/notes.txt' '+++ b/src/notes.txt' '@@ -1 +1,2 @@' ' before' '+B' | git apply`, "mine.txt", true],
  ["src/notes.txt", String.raw`printf '--- a/src/notes.txt\n+++ b/src/notes.txt\n@@ -1 +1,2 @@\n before\n+B\n' | git apply`, "mine.txt", true],
  ["src/notes.txt", "patch -Np1 <<'EOF'\n" + patchBody, "mine.txt", true],
  ["src/notes.txt", "git apply <<'EOF'\n" + patchBody, "mine.txt", true],
  ["src/notes.txt", "# don't stop\n" + perlList],
  ["src/notes.txt", "cat > x.txt <<'EOF'\nIt's done\nEOF\n" + perlList],
  ["src/notes.txt", String.raw`cd . && bash -c 'perl -pi -e "s/before/before\nB/" src/{notes.txt,other.txt}'`],
  ["src/über.txt", String.raw`git apply <<'EOF'
--- "a/src/\303\274ber.txt"
+++ "b/src/\303\274ber.txt"
@@ -1 +1,2 @@
 before
+B
EOF`, "mine.txt", true],
  ["src/notes.txt", "git apply changes.diff && echo '--- status ---' && git status --short", "mine.txt", true],
  ["src/notes.txt", "echo '--- applying patch ---' && git apply changes.diff", "mine.txt", true],
  ["src/notes.txt", "git apply first.diff\ngit apply <<'EOF'\n--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b\nEOF", "mine.txt", true],
  ["src/notes.txt", "git apply changes.diff", "mine.txt", true],
  ["src/notes.txt", "PROBE=`git apply changes.diff 2>&1`; echo $PROBE", "mine.txt", true],
  ["src/notes.txt", "cat changes.diff | (PROBE=`git apply`; echo $PROBE)", "mine.txt", true],
  ["src/notes.txt", "patch -p1 < changes.diff", "mine.txt", true],
]) test(`undo cannot discard a command's intervening save: ${JSON.stringify(clip(command, 90))}`, async (t) => {
  const reported = clip(command, TOOL_FIELD_LIMIT);
  const keepBoth = keepMine || reported !== command;
  const { app, chat, plain, ask, read, back } = await answered(t, { [name]: "before\n" }, null);
  simultaneous(app);
  const other = await newChat(plain);
  const opened = app.runs.opened.bind(app.runs);
  const ready = Promise.withResolvers(), proceed = Promise.withResolvers();
  t.after(() => proceed.resolve());
  app.runs.opened = async (run, ...args) => {
    const result = await opened(run, ...args);
    if (run.chat === chat) {
      await run.changing.ready;
      ready.resolve();
      await proceed.promise;
    } else if (run.chat === other) {
      const tool = run.writer.tool.bind(run.writer);
      run.writer.tool = step => tool(step.name === "command" ? { ...step, command: reported } : step);
    }
    return result;
  };
  const both = "before\nB\nA\n";
  const first = ask(edit({ [name]: both, [mine]: "A" }));
  await ready.promise;
  const second = await ask(`run ${JSON.stringify({ [name]: "before\nB\n" })}`, {}, other);
  assert.ok(second.agent_activity.some(step => step.command === reported));
  assert.equal(read(name), "before\nB\n");
  proceed.resolve();
  const turn = await first;
  const file = turn.changes.files.find(file => file.path === name);
  const result = how(await back(null, turn));
  assert.deepEqual([file.unsure, file.undo, result, read(name), read(mine)],
    [true, undefined, { [name]: "shared", [mine]: keepBoth ? "shared" : "back" }, both, keepBoth ? "A" : null]);
  assert.deepEqual(how(await back([name], turn)), { [name]: "shared" });
  assert.equal(read(name), both);
});

test("a command cut by the provider adapter proves no writes, one at the limit is complete", () => {
  const folder = process.cwd(), turn = { agent_activity: [] };
  const writer = new Writer({ turn, record() {} });
  const model = new ChatGPTTurn({ workspace: folder, emit: event => writer.handle(event), finish() {} });
  const command = "touch a.txt ".padEnd(TOOL_FIELD_LIMIT, " ");
  for (const [id, text] of [["whole", command], ["cut", command + "&& cd src"]]) {
    const item = { type: "commandExecution", id, command: text, cwd: folder, status: "completed", exitCode: 0 };
    model.notification("item/completed", { item });
  }
  assert.equal(turn.agent_activity[1].command, command + "…");
  const runs = Object.create(Runs.prototype);
  assert.deepEqual(runs.ran({ turn, writer }).map(step => step.text), [command]);
});

test("a hidden parent in a parallel subfolder can only dispute matching names", () => {
  const folder = process.cwd(), child = path.join(folder, "child");
  const turn = { agent_activity: [] }, other = { agent_activity: [] };
  const runs = Object.create(Runs.prototype);
  const writer = new Writer({ turn, record() {} });
  for (const name of ["a.txt", "src/A.txt", "other.txt"]) writer.tool({ name: "write", id: name, state: "succeeded", path: name });
  const peer = new Writer({ turn: other, record() {} });
  const model = new ChatGPTTurn({ workspace: child, emit: event => peer.handle(event), finish() {} });
  const item = { type: "fileChange", id: "edit", changes: [{ path: path.join(folder, "a.txt") }] };
  for (const [method, status] of [["item/started", "inProgress"], ["item/completed", "completed"]]) {
    model.notification(method, { item: { ...item, status } });
    assert.equal(other.agent_activity[0].path, "…/a.txt");
    assert.deepEqual([...runs.edited({ turn: other })], []);
    const { shared } = runs.shared({ folder, turn, others: new Set([{ folder: child, turn: other }]) });
    assert.deepEqual([...shared], ["a.txt", "src/A.txt"]);
  }
});

test("a save after an edit was reported but before comparison cannot become the answer's work", async (t) => {
  const { app, ask, write, read, back } = await answered(t, { "a.txt": "before" }, null);
  const finish = app.changes.finish.bind(app.changes);
  app.changes.finish = (...args) => { write("a.txt", "later save"); return finish(...args); };
  const turn = await ask(edit({ "a.txt": "agent" }));
  assert.equal(turn.changes.files[0].unsure, true);
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "shared" });
  assert.equal(read("a.txt"), "later save");
});

test("a picture and what helpers tell each other write nothing: what the person saved meanwhile stays", async (t) => {
  const fake = await FakeServer.open(t, { greeting: { consens_helpers: true, consens_images: true } });
  const painter = new Painter(fake);
  const { app, server, plain, write, back, read } = await answered(t, { "a.txt": "1", "mine.txt": "before" }, null, { server: fake });
  app.pictures.again = 5;
  const during = async (chat, words, ready, end) => {
    const asked = server.request("POST", "/agent", question(chat, words, { consens_images: true }));
    await until(ready);
    write("mine.txt", "person");
    end();
    const { turn } = (await asked.finish()).frames.at(-1).data;
    assert.deepEqual(turn.changes.files.map((file) => [file.path, file.undo === true]), [["a.txt", true], ["mine.txt", false]]);
    assert.deepEqual(how(await back(null, turn, chat)), { "a.txt": "back", "mine.txt": "shared" });
    assert.deepEqual([read("a.txt"), read("mine.txt")], ["1", "person"]);
    write("mine.txt", "before");
    return turn.agent_activity.map(({ name }) => name);
  };
  painter.hold = true;
  const painted = await during(await newChat(plain), calls(["delegate", part(edit({ "a.txt": "2" }))], ["create_image", { description: "A boat" }]), () => painter.asked.length, () => { painter.hold = false; });
  assert.ok(painted.includes("create_image"));
  const talking = await newChat(plain);
  const together = { together: true, tasks: [{ title: "A", task: "slow slow slow" }, { title: "B", task: calls(["message_helper", { helper: 1, message: "I do a.txt" }]) }] };
  const told = await during(talking, calls(["delegate", together], ["delegate", { together: false, ...part(edit({ "a.txt": "2" })) }]), () => app.runs.running.size === 3 && app.runs.running.get(talking)?.looked, () => {});
  assert.ok(told.includes("helper_messages"));
});

test("what a helper did in any of its rounds for this answer is the answer's, and nothing of an earlier one", async (t) => {
  const { app, server, chat, ask, write, back, read } = await answered(t, { "a.txt": "1", "b.txt": "1" }, null);
  const thanked = (task) => calls(["delegate", part(task)], ["message_helper", { helper: 1, message: "thanks" }], ["wait_for_helpers", {}]);
  for (const task of [edit({ "a.txt": "2" }), `run ${JSON.stringify({ "a.txt": "2" })}`]) {
    const turn = await ask(thanked(task));
    assert.deepEqual(turn.changes.files.map((file) => [file.path, file.undo === true]), [["a.txt", true]], task);
    assert.deepEqual([how(await back(null, turn)), read("a.txt")], [{ "a.txt": "back" }, "1"]);
  }
  // Cut off, and the next answer goes on with the same helper.
  const first = server.request("POST", "/agent", question(chat, calls(["delegate", part(edit({ "a.txt": "3" }))], ["delegate", part("slow slow slow slow slow slow")])));
  await until(() => read("a.txt") === "3" && app.runs.running.get(chat)?.helpers.length === 2);
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await first.finish();
  await until(() => app.runs.idle);
  const { id } = app.store.turn(chat, app.store.get(chat).turn_count);
  const open = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.finish = (...given) => { write("a.txt", "person"); return open(...given); };
  const next = await ask(calls(["message_helper", { helper: 1, message: edit({ "b.txt": "3" }) }], ["wait_for_helpers", {}]), { resume: true, turn: id });
  assert.deepEqual(next.changes.files.map((file) => [file.path, file.undo === true]), [["b.txt", true], ["a.txt", false]]);
});

test("a merge beside an answer with commands stays when the answer goes back", async (t) => {
  const { app, ask, back, at, read, write, project } = await answered(t, { "app.js": "old\n", "lib/util.js": "old\n", "gone.js": "x\n" }, null);
  const git = (...words) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...words], { cwd: project, stdio: "pipe" });
  // The byte comparisons after undo must not depend on the machine's checkout settings.
  write(".gitattributes", "*.js text eol=lf\n");
  git("init", "-qb", "main");
  git("add", ".");
  git("commit", "-qm", "one");
  git("checkout", "-qb", "next");
  write("app.js", "new\n");
  write("lib/util.js", "new\n");
  write("lib/more.js", "new\n");
  fs.rmSync(at("gone.js"));
  git("add", "-A");
  git("commit", "-qm", "two");
  git("checkout", "-q", "main");
  const open = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.finish = (...given) => { git("merge", "-q", "--ff-only", "next"); return open(...given); };
  // Also a file that a command only names: Git brought it.
  const turn = await ask(`write ${JSON.stringify({ "study.svg": "<svg/>" })}`);
  const named = async () => { git("reset", "-q", "--hard", "HEAD~1"); return ask(`run ${JSON.stringify({ "app.js": "mine\n" })}`); };
  const flags = ({ changes }) => changes.files.map((file) => [file.path, file.other === true, file.undo === true]);
  assert.deepEqual(flags(turn), [["study.svg", false, true], ["app.js", true, false], ["gone.js", true, false], ["lib/more.js", true, false], ["lib/util.js", true, false]]);
  assert.deepEqual(how(await back(null, turn)), { "study.svg": "back", "app.js": "shared", "gone.js": "shared", "lib/more.js": "shared", "lib/util.js": "shared" });
  assert.deepEqual([read("study.svg"), read("app.js"), read("gone.js"), read("lib/more.js"), read("lib/util.js")], [null, "new\n", null, "new\n", "new\n"]);
  assert.equal(String(git("status", "--short")), "");
  app.runs.changes.finish = (...given) => { git("checkout", "-q", "app.js"); git("merge", "-q", "--ff-only", "next"); return open(...given); };
  const second = await named();
  assert.ok(second.changes.files.every(({ undo }) => !undo), JSON.stringify(second.changes));
  await back(null, second);
  assert.equal(read("app.js"), "new\n");
});

test("a command takes back what it names and changed while it ran, and nothing beside it", async (t) => {
  const { app, ask, back, read, write } = await answered(t, { "a.txt": "1", "b.txt": "1" }, null);
  const open = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.finish = (...given) => { write("b.txt", "person"); return open(...given); };
  const turn = await ask(`run ${JSON.stringify({ "a.txt": "2" })}`);
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "b.txt": "shared" });
  assert.deepEqual([read("a.txt"), read("b.txt")], ["1", "person"]);
});

/** A busy computer: until `over` the thread hears of the end of an answer only when `go` says so, and by then that one is long over. */
function belated(app) {
  const { changes } = app.runs, { start } = changes, waiting = [];
  let held = true;
  changes.start = (data) => {
    const worker = start(data), { postMessage } = worker;
    worker.postMessage = (message) => (held ? waiting.push(() => postMessage.call(worker, message)) : postMessage.call(worker, message));
    return worker;
  };
  changes.limits.after = LIMITS.after;
  const go = () => { for (const one of waiting.splice(0)) one(); };
  return { go, over: () => { held = false; changes.limits.after = 30_000; } };
}
const listed = async (saved, id, turn) => until(async () => (await saved(id)).find((one) => one.id === turn.id && one.changes));
const claims = ({ changes }) => Object.fromEntries(changes.files.map(({ path: name, other, unsure, undo }) => [name, undo ? "undo" : unsure ? "unsure" : other ? "other" : "own"]));

const LATER = {
  "saves it at once": ({ write }) => write("a.txt", "person"),
  "saves it a second later": async ({ write }) => { await sleep(1000); write("a.txt", "person"); },
  "puts an older file in its place": ({ write, at }) => {
    write("old.txt", "person");
    fs.utimesSync(at("old.txt"), new Date(2020, 1, 1), new Date(2020, 1, 1));
    fs.renameSync(at("old.txt"), at("a.txt"));
  },
  "saves it, and the clock of the disk says it was before": ({ write, at }) => { write("a.txt", "person"); fs.utimesSync(at("a.txt"), new Date(2020, 1, 1), new Date(2020, 1, 1)); },
  "gives it another name": ({ at }) => fs.renameSync(at("a.txt"), at("mine.txt")),
  "deletes it, and the folder changes again": async ({ at, write }) => { fs.rmSync(at("a.txt")); await sleep(50); write("mine.txt", "person"); },
  "deletes its folder": ({ at }) => fs.rmSync(at("deep"), { recursive: true }),
};
for (const [what, act] of Object.entries(LATER)) for (const stopped of [false, true]) {
  test(`a command's file stays the person's who ${what} after the ${stopped ? "stop" : "answer"}, before its late list is there`, async (t) => {
    const setup = await answered(t, { "a.txt": "1", "deep/b.txt": "1" }, null), { app, server, chat, ask, back, saved, all, read } = setup;
    const late = belated(app), words = `run ${JSON.stringify({ "a.txt": "2", "deep/b.txt": "2" })}`;
    let turn;
    if (stopped) {
      const body = question(chat, `${words}\n\nhush`);
      const answer = server.request("POST", "/agent", body);
      await until(() => read("deep/b.txt") === "2");
      await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
      const { data } = (await answer.finish()).frames.at(-1);
      assert.equal(data.code, "cancelled");
      turn = data.saved_answer.turn;
    } else turn = await ask(words);
    assert.equal(turn.changes, undefined);
    await act(setup);
    const stands = () => all().map((name) => [name, fs.statSync(setup.at(name)).isFile() ? read(name) : null]), before = stands();
    late.go();
    const found = claims(await listed(saved, chat, turn));
    assert.deepEqual([found["a.txt"], found["deep/b.txt"]], ["unsure", "unsure"]);
    assert.deepEqual([...new Set(Object.values(how(await back(null, turn))))], ["shared"]);
    assert.deepEqual(stands(), before);
  });
}

test("a file another chat still writes stays its own when the list of a command comes too late", async (t) => {
  const { app, plain, server, chat, ask, back, saved, read } = await answered(t, { "a.txt": "1" }, null);
  simultaneous(app);
  const late = belated(app), turn = await ask(`run ${JSON.stringify({ "a.txt": "2" })}`);
  const other = await newChat(plain), body = question(other, `${edit({ "a.txt": "theirs" })}\n\nhush`);
  const slow = server.request("POST", "/agent", body);
  await until(() => read("a.txt") === "theirs");
  late.go();
  assert.deepEqual(claims(await listed(saved, chat, turn)), { "a.txt": "unsure" });
  await back(null, turn);
  assert.equal(read("a.txt"), "theirs", "while it works");
  late.over();
  await server.ask("POST", `/agent/chats/${other}/requests/${body.client_request_id}/stop`, {});
  await slow.finish();
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "shared" });
  assert.equal(read("a.txt"), "theirs");
});

test("what an agent edited itself goes back from a late list as well, and what the person did to it since stays", async (t) => {
  const { app, chat, ask, back, again, saved, read, write, at } = await answered(t, { "a.txt": "1", "b.txt": "1", "c.txt": "1", "gone.txt": "1" }, null);
  const late = belated(app), turn = await ask(edit({ "a.txt": "2", "b.txt": "2", "c.txt": "2", "gone.txt": null, "new.txt": "2" }));
  write("b.txt", "person");
  fs.rmSync(at("c.txt"));
  late.go();
  assert.deepEqual(claims(await listed(saved, chat, turn)), { "a.txt": "undo", "b.txt": "unsure", "c.txt": "unsure", "gone.txt": "undo", "new.txt": "undo" });
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "b.txt": "shared", "c.txt": "shared", "gone.txt": "back", "new.txt": "back" });
  assert.deepEqual(["a.txt", "b.txt", "c.txt", "gone.txt", "new.txt"].map(read), ["1", "person", null, "1", null]);
  await again(null, turn);
  assert.deepEqual(["a.txt", "b.txt", "c.txt", "gone.txt", "new.txt"].map(read), ["2", "person", null, null, "2"]);
});

test("a late list takes nothing away from the next answer in its folder", async (t) => {
  const { app, chat, ask, back, saved, read, write, server } = await answered(t, { "a.txt": "1", "b.txt": "1" }, null);
  const late = belated(app), turn = await ask(edit({ "a.txt": "2" }));
  late.over();
  // Neither before nor after the first answer, so its thread knows of no use for the copy.
  write("b.txt", "person");
  const body = question(chat, `${edit({ "b.txt": "2" })}\n\nhush`), next = server.request("POST", "/agent", body);
  await until(() => read("b.txt") === "2");
  late.go();
  assert.equal(claims(await listed(saved, chat, turn))["a.txt"], "undo");
  // Its thread tidies up right behind its list.
  await sleep(200);
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  const second = (await next.finish()).frames.at(-1).data.saved_answer.turn;
  assert.deepEqual(second.changes.files.map(({ path: name, lines, undo }) => [name, lines, undo]), [["b.txt", true, true]]);
  assert.deepEqual(how(await back(null, second)), { "b.txt": "back" });
  assert.equal(read("b.txt"), "person");
});

test("after hundreds of steps an answer still takes back what it edited and what its commands changed", async (t) => {
  const { app, ask, back, read, write } = await answered(t, { "a.txt": "1", "b.txt": "1", "c.txt": "1" }, null);
  const start = app.runs.changes.begin.bind(app.runs.changes);
  const finish = app.runs.changes.finish.bind(app.runs.changes);
  app.runs.changes.begin = (...given) => {
    const { writer } = [...app.runs.running.values()][0];
    for (let i = 0; i < 400; i += 1) writer.activity("x", `${i}`, "tool", { name: "vm_read_file", status: "succeeded" });
    return start(...given);
  };
  app.runs.changes.finish = (...given) => { write("c.txt", "person"); return finish(...given); };
  const edited = await ask(`write ${JSON.stringify({ "a.txt": "2" })}`);
  assert.equal(edited.agent_activity.filter(({ name }) => name === "vm_write_file").length, 1);
  assert.deepEqual(how(await back(null, edited)), { "a.txt": "back", "c.txt": "shared" });
  write("c.txt", "1");
  const ran = await ask(`run ${JSON.stringify({ "b.txt": "2" })}`);
  assert.ok(!ran.agent_activity.some(({ name }) => name === "vm_exec"), "the turn itself stays small");
  assert.deepEqual(how(await back(null, ran)), { "b.txt": "back", "c.txt": "shared" });
  assert.deepEqual([read("a.txt"), read("b.txt"), read("c.txt")], ["1", "1", "person"]);
});

test("an answer from before that was known: only what it edited by name goes back, and what is back comes again", async (t) => {
  const { app, ask, back, again, read, chat } = await answered(t, { "a.txt": "1", "b.txt": "1" }, null);
  const old = (turn) => {
    const file = path.join(app.store.path(chat, "undo"), `${turn.id}.json`);
    const { own: _own, ...record } = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify(record));
  };
  const command = await ask(`run ${JSON.stringify({ "b.txt": "2" })}`);
  old(command);
  assert.deepEqual([how(await back(null, command)), read("b.txt")], [{ "b.txt": "shared" }, "2"]);
  const edited = await ask(`write ${JSON.stringify({ "a.txt": "2" })}`);
  old(edited);
  assert.deepEqual([how(await back(null, edited)), read("a.txt")], [{ "a.txt": "back" }, "1"]);
  assert.deepEqual([how(await again(null, edited)), read("a.txt")], [{ "a.txt": "there" }, "2"]);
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

test("an ß that became ss is the same file for a Mac: taken back one by one, nothing gets lost", { skip: process.platform !== "darwin" }, async (t) => {
  const { back, all, read } = await answered(t, { "Straße.txt": "1" }, { "Straße.txt": null, "Strasse.txt": "1" });
  assert.deepEqual(how(await back(["Straße.txt"])), { "Straße.txt": "changed" });
  assert.deepEqual(all(), ["Strasse.txt"]);
  assert.deepEqual(how(await back()), { "Strasse.txt": "back", "Straße.txt": "back" });
  assert.deepEqual([all(), read("Straße.txt")], [["Straße.txt"], "1"]);
});

test("a drive without safe paths to an open folder keeps every file and says why", { skip: process.platform !== "darwin" }, async (t) => {
  const { turn, back, all, read, app, chat } = await answered(t, { "a.txt": "1", "d/gone.txt": "g" }, { "a.txt": "2", "d/gone.txt": null, "n/new.txt": "n" });
  const before = all();
  // As on exFAT, where a Mac knows no file by its number.
  const { statSync } = fs;
  fs.statSync = (file, options) => (String(file).startsWith("/.vol/") ? undefined : statSync(file, options));
  t.after(() => { fs.statSync = statSync; });
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "disk", "d/gone.txt": "disk", "n/new.txt": "disk" });
  assert.deepEqual([all(), read("a.txt"), app.store.get(chat).undoing], [before, "2", undefined]);
  fs.statSync = statSync;
  assert.deepEqual(how(await back(null, turn)), { "a.txt": "back", "d/gone.txt": "back", "n/new.txt": "back" });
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

test("cut off at any step, each file is whole, and chat, record and folder say the same after the next start", async (t) => {
  const files = { "a.txt": ["1", "2"], "gone.txt": ["1", null], "new/n.txt": [null, "2"] };
  const steps = ["mkdtempSync", "copyFileSync", "openSync", "writeFileSync", "fchmodSync", "fsyncSync", "renameSync", "linkSync", "unlinkSync", "rmSync", "rmdirSync", "mkdirSync"];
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
          dead ||= left === 0;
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
      assert.deepEqual(all(), back ? ["a.txt", "gone.txt"] : ["a.txt", "new", path.join("new", "n.txt")], at);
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
  fs.linkSync = (...args) => { links += 1; const done = linkSync(...args); if (links === 2) free = fullDisk(t); return done; };
  await undo.step(id, turn, { back: true }).catch(({ code }) => assert.equal(code, "ENOSPC"));
  free();
  fs.linkSync = linkSync;
  undo.recover();
  assert.deepEqual([read("a.txt"), read("b.txt"), all()], ["1", "2", ["a.txt", "b.txt"]]);
  assert.deepEqual(undo.record(id, turn).files.map(({ back }) => Boolean(back)), [true, false]);
  assert.deepEqual(how({ files: await undo.step(id, turn, { back: true }) }), { "a.txt": "back", "b.txt": "back" });
});

test("a version that has to last is on the disk, also where it was kept before", (t) => {
  const dir = tempDir(t);
  const bytes = Buffer.from("one\n");
  const change = { path: "a.txt", before: { sum: sumOf(bytes), mode: 0o644, bytes }, after: null };
  const turn = "a".repeat(32), forced = [], real = fs.fsyncSync;
  fs.fsyncSync = (handle) => { forced.push(fs.fstatSync(handle).ino); };
  t.after(() => { fs.fsyncSync = real; });
  entry(dir, turn, change);
  assert.deepEqual(forced, []);
  entry(dir, turn, change, true);
  assert.deepEqual(forced, [fs.statSync(path.join(dir, `${turn}.${change.before.sum}`)).ino]);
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
});

test("the disk identifies a folder through a link and through a link to a child", (t) => {
  const root = tempDir(t);
  const parent = path.join(root, "shop"), child = path.join(parent, "src"), alias = path.join(root, "alias");
  fs.mkdirSync(child, { recursive: true });
  fs.symlinkSync(child, alias, "junction");
  assert.equal(overlap(parent, alias), true);
  assert.equal(overlap(alias, child), true);
  const other = path.join(root, "Shop");
  if (fs.existsSync(other)) assert.equal(overlap(other, child), true);
  else {
    fs.mkdirSync(other);
    assert.equal(overlap(other, child), false);
  }
});

test("a folder overlaps itself and its children, not a sibling with the same prefix", () => {
  const parent = path.resolve("a");
  const child = path.join(parent, "b");
  assert.equal(overlap(parent, parent), true);
  assert.equal(overlap(parent, child), true);
  assert.equal(overlap(child, parent), true);
  assert.equal(overlap(parent, path.resolve("ab")), false);
  assert.equal(overlap("", parent), false);
});

/** A chat in a folder of its own: an answer changed files there, and then several models were asked, each with a copy of the folder. */
async function askedSeveral(t, words = "think", options = {}) {
  const setup = await granted(t, options);
  const { app, server, browser } = setup;
  const chat = await newChat(server);
  const ask = async (text, more) => (await server.ask("POST", "/agent", question(chat, text, more))).frames.at(-1).data.turn;
  const first = await ask(`run ${JSON.stringify({ "d/a.txt": "one", "b.txt": "two" })}`);
  const several = await ask(words, { models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) });
  const signed = browser.at(server);
  const step = (back, paths) => signed.ask("POST", `/agent/chats/${chat}/turns/${first.id}/undo`, { back, ...(paths ? { paths } : {}) });
  const answer = several.agent_activity.find((item) => item.name === "ask_several").helpers[1].id;
  return {
    ...setup, chat, ask, first, several, answer, step,
    pick: () => server.ask("POST", `/agent/chats/${chat}/turns/${several.id}/pick`, { answer }),
    shown: async () => Object.fromEntries((await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns[0].changes.files.map((file) => [file.path, file.back ? "back" : "there"])),
    there: (name) => fs.existsSync(path.join(app.store.get(chat).folder, name)),
  };
}

test("what was taken back while several models had copies is taken back in the one the chat goes on with", async (t) => {
  const { step, ask, shown, there, app, chat, drivers } = await askedSeveral(t);
  const before = app.store.get(chat).folder;
  assert.deepEqual(how((await step(true)).json), { "b.txt": "back", "d/a.txt": "back" });
  await ask("hi", { model_id: "plan:chatgpt:gpt-test" });
  assert.notEqual(app.store.get(chat).folder, before);
  assert.deepEqual([await shown(), there("b.txt"), there("d")], [{ "b.txt": "back", "d/a.txt": "back" }, false, false]);
  assert.match(drivers.chatgpt.log.at(-1).text, /were taken back\. The files no longer have them:\n- b\.txt\n- d\/a\.txt/);
  assert.deepEqual(how((await step(false)).json), { "b.txt": "there", "d/a.txt": "there" });
  assert.deepEqual([await shown(), there("b.txt"), there("d/a.txt")], [{ "b.txt": "there", "d/a.txt": "there" }, true, true]);
});

test("in the folder of the answer that was taken a file it changed itself stays, and counts as not taken back", async (t) => {
  const { app, step, pick, answer, shown, chat } = await askedSeveral(t);
  const at = (name) => path.join(app.store.get(answer).folder, name);
  fs.writeFileSync(at("b.txt"), "the answer's own");
  assert.deepEqual(how((await step(true)).json), { "b.txt": "back", "d/a.txt": "back" });
  const kept = at("b.txt");
  assert.equal((await pick()).status, 200);
  await app.runs.undo.settled(chat);
  assert.equal(fs.readFileSync(kept, "utf8"), "the answer's own");
  assert.deepEqual(await shown(), { "b.txt": "there", "d/a.txt": "back" });
  assert.deepEqual(how((await step(true)).json), { "b.txt": "changed", "d/a.txt": "back" });
});

test("a branch made right after the answer was taken has the files as its messages say", async (t) => {
  const { app, server, step, pick, chat } = await askedSeveral(t);
  await step(true);
  const { undo } = app.runs;
  const { write } = undo;
  // The files go back in the new folder only a moment later.
  undo.write = async (...given) => { await sleep(150); return write.apply(undo, given); };
  assert.equal((await pick()).status, 200);
  const { json: { chat_id: id } } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  const { files } = (await server.ask("GET", `/bookmarks/${id}/conversation`)).json.turns[0].changes;
  const { folder } = app.store.get(id);
  assert.notEqual(folder, app.store.get(chat).folder);
  assert.deepEqual(files.map((file) => [file.path, Boolean(file.back), fs.existsSync(path.join(folder, file.path))]), [["b.txt", true, false], ["d/a.txt", true, false]]);
});

test("until the folder is copied for several models nothing in it goes back", async (t) => {
  const { app, server, browser } = await granted(t);
  const chat = await newChat(server);
  const { turn } = (await server.ask("POST", "/agent", question(chat, `run ${JSON.stringify({ "a.txt": "one" })}`))).frames.at(-1).data;
  const { several } = app.runs;
  const { copy } = several;
  let go;
  const wait = new Promise((resolve) => { go = resolve; });
  several.copy = async (...given) => { await wait; return copy.apply(several, given); };
  const asked = server.request("POST", "/agent", question(chat, "think", { models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) }));
  await until(() => app.runs.running.get(chat)?.folder);
  const step = () => browser.at(server).ask("POST", `/agent/chats/${chat}/turns/${turn.id}/undo`, { back: true });
  assert.equal((await step()).json.code, "folder_busy");
  app.runs.enforce();
  go();
  assert.equal((await asked.finish()).frames.at(-1).data.turn.status, "completed");
  assert.deepEqual(how((await step()).json), { "a.txt": "back" });
});

test("cut off or refused by the disk while an answer is taken: nothing counts as taken back that is there", async (t) => {
  for (const wrong of ["dead", "ENOSPC"]) {
    const { app, step, pick, shown, there, chat, server, home } = await askedSeveral(t);
    await step(true);
    const { store } = app;
    const write = store.write.bind(store);
    const taken = (value) => Boolean(value.agent_settings?.picked);
    let off = false;
    store.write = (file, value) => {
      if (off) throw Object.assign(new Error(wrong), { code: wrong });
      write(file, value);
      off = taken(value);
    };
    await pick();
    await app.runs.undo.settled(chat);
    let now = there;
    let one = app;
    if (wrong === "dead") {
      await app.stop();
      ({ app: one } = await computer(t, { server, home }));
      now = (name) => fs.existsSync(path.join(one.store.get(chat).folder, name));
    } else {
      assert.deepEqual([await shown(), now("b.txt"), now("d/a.txt")], [{ "b.txt": "there", "d/a.txt": "there" }, true, true], wrong);
      off = false;
      store.write = write;
      app.runs.recover();
    }
    one.runs.recover();
    await one.runs.undo.settled(chat);
    assert.equal(one.store.flush(), null);
    const said = await shown();
    for (const [name, how_] of Object.entries(said)) assert.equal(now(name), how_ === "there", `${wrong}: ${name}`);
    assert.deepEqual([one.store.get(chat).picking, one.store.get(chat).undoing], [undefined, undefined]);
  }
});

test("a step the disk refused is finished before the next one of another answer", posix, async () => {
  const { id, turn, open, read } = alone({ "a.txt": ["1", "2"] });
  const { undo, store } = open();
  const { saveTurn } = store;
  store.saveTurn = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  await assert.rejects(undo.step(id, turn, { back: true }), { code: "ENOSPC" });
  store.saveTurn = saveTurn;
  assert.equal(read("a.txt"), "1");
  await assert.rejects(undo.step(id, "e".repeat(32), { back: true }), { code: "undo_gone" });
  assert.equal(store.get(id).undoing, undefined);
  assert.equal(store.findTurn(id, turn).changes.files[0].back, true);
});

test("undo and redo select an exact path even with tabs and matching names in other repositories", posix, async (t) => {
  const names = ["left/preis", "left/preis\tneu.txt", "left/preis neu.txt", "right/preis\tneu.txt", "left/nested/preis\tneu.txt"];
  const files = (text) => Object.fromEntries(names.map((name, index) => [name, text + index]));
  const { read, back, again } = await answered(t, files("old"), files("new"), {
    how: "write",
    prepare(at) {
      for (const folder of ["left", "right", "left/nested"]) execFileSync("git", ["init", "-qb", "main"], { cwd: at(folder) });
    },
  });
  const chosen = names[1];
  assert.deepEqual(how(await back([chosen])), { [chosen]: "back" });
  assert.deepEqual(names.map(read), ["new0", "old1", "new2", "new3", "new4"]);
  assert.deepEqual(how(await again([chosen])), { [chosen]: "there" });
  assert.deepEqual(names.map(read), Object.values(files("new")));
});

test("a checkout inside one child repository does not belong to a command, its neighbour is independent", async (t) => {
  const { app, ask, back, read, at, write } = await answered(t, { "a/same": "start", "b/same": "start" }, null);
  const git = (folder, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...args], { cwd: at(folder), stdio: "pipe" });
  for (const dir of ["a", "b"]) {
    git(dir, "init", "-qb", "main");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
  }
  git("a", "switch", "-qc", "next");
  write("a/same", "from git");
  git("a", "commit", "-qam", "other");
  git("a", "switch", "-q", "main");
  const finish = app.changes.finish.bind(app.changes);
  app.changes.finish = (...args) => { git("a", "switch", "-qf", "next"); return finish(...args); };
  const turn = await ask('run {"a/same":"temporary","b/same":"own"}');
  assert.deepEqual(how(await back(null, turn)), { "a/same": "shared", "b/same": "back" });
  assert.deepEqual([read("a/same"), read("b/same")], ["from git", "start"]);
});

test("a comma in a single write cannot give undo another person's save", async (t) => {
  const name = "Brief an Meier, Hans.txt";
  const { app, ask, write, read, back, chat } = await answered(t, { "Hans.txt": "alt" }, null);
  const original = app.runs.step.bind(app.runs);
  app.runs.step = (run, item) => {
    if (item.path === name) write("Hans.txt", "neu");
    return original(run, item);
  };
  const turn = await ask(edit({ [name]: "letter" }));
  const outcome = how(await back(null, turn));
  assert.equal(read("Hans.txt"), "neu");
  assert.deepEqual(outcome, { [name]: "back", "Hans.txt": "shared" });
  assert.deepEqual([...app.runs.editedBy(chat, turn.id)], [name]);
  assert.equal(read(name), null);
});

test("Codex file groups keep their boundaries for writing, competing and reading back", () => {
  const folder = process.cwd();
  const turn = { agent_activity: Array.from({ length: 400 }, (_, i) => ({ id: "kept-" + i })) };
  const writes = [];
  const runs = Object.assign(Object.create(Runs.prototype), {
    changes: { written: (_, paths) => writes.push(paths) }, tasks: { changed() {} },
    store: { get() {}, findTurn: () => JSON.parse(JSON.stringify(turn)) },
  });
  const run = { folder, turn, changing: {} };
  const writer = new Writer({ turn, record: (_, data) => runs.step(run, data) });
  const model = new ChatGPTTurn({ workspace: folder, emit: event => writer.handle(event), finish() {} });
  const names = ["Meier, Hans.txt", "a.txt"];
  const item = { type: "fileChange", id: "first", changes: names.map(name => ({ path: path.join(folder, name) })) };
  model.notification("item/started", { item: { ...item, status: "inProgress" } });
  const concurrent = { folder, others: new Set([{ folder, turn, writer }]) };
  assert.deepEqual([...runs.shared(concurrent).shared], names);
  model.notification("item/completed", { item: { ...item, status: "completed" } });
  const single = names.join(", ");
  model.notification("item/completed", { item: { ...item, id: "second", status: "completed", changes: [{ path: single }] } });
  assert.deepEqual(writes, [names, [single]]);
  assert.deepEqual([...runs.editedBy("chat", "turn")], [...names, single]);
  assert.deepEqual([...runs.shared(concurrent).shared], [...names, single]);
});

test("a legacy comma label is only evidence against ownership, even with a saved comparison", async (t) => {
  const { app, turn, chat, back, read, project } = await answered(t, { "Hans.txt": "alt" }, { "Hans.txt": "neu" }, { how: "write" });
  const before = app.store.findTurn.bind(app.store);
  app.store.findTurn = (...args) => {
    const saved = structuredClone(before(...args));
    const step = saved.agent_activity.find(item => item.name === "vm_write_file");
    delete step.paths;
    step.path = "Brief an Meier, Hans.txt";
    return saved;
  };
  assert.deepEqual([...app.runs.editedBy(chat, turn.id)], []);
  const other = { folder: project, turn: app.store.findTurn(chat, turn.id) };
  assert.ok(app.runs.shared({ folder: project, turn, others: new Set([other]) }).shared.has("Hans.txt"));
  assert.deepEqual(how(await back()), { "Hans.txt": "shared" });
  assert.equal(read("Hans.txt"), "neu");
});

test("a clipped group identifies only complete names, and a hidden parent never identifies a project path", () => {
  const turn = { agent_activity: [] };
  const writer = new Writer({ turn, record() {} });
  const runs = Object.create(Runs.prototype);
  const model = new ChatGPTTurn({ workspace: process.cwd(), emit: event => writer.handle(event), finish() {} });
  const names = Array.from({ length: 120 }, (_, i) => "Meier, Hans " + String(i).padStart(3, "0") + ".txt");
  const changes = names.map(path => ({ path }));
  model.notification("item/started", { item: { type: "fileChange", id: "group", status: "inProgress", changes: changes.slice(0, 1) } });
  model.notification("item/completed", { item: { type: "fileChange", id: "group", status: "completed", changes } });
  writer.tool({ name: "edit", id: "hidden", state: "succeeded", path: "…/outside.txt" });
  const label = turn.agent_activity[0].path;
  assert.ok(label.endsWith("…"));
  const retained = names.filter(name => label.includes(name));
  assert.ok(retained.length > 1 && retained.length < names.length);
  assert.deepEqual([...runs.edited({ turn })], retained);
  const own = { agent_activity: [] };
  new Writer({ turn: own, record() {} }).tool({ name: "write", id: "last", state: "succeeded", path: names.at(-1) });
  const folder = process.cwd();
  assert.ok(runs.shared({ turn: own, folder, others: new Set([{ turn, folder }]) }).shared.has(names.at(-1)));
});

test("a literal backslash in a file name does not identify a nested file", posix, () => {
  const turn = { agent_activity: [] };
  const writer = new Writer({ turn, record() {} });
  writer.tool({ name: "write", id: "single", state: "succeeded", path: "a\\b.txt" });
  assert.deepEqual([...Runs.prototype.edited({ turn })], ["a\\b.txt"]);
});

test("an empty completion cannot confirm the preview but still warns another writer", () => {
  const turn = { agent_activity: [] }, own = { agent_activity: [] };
  const writer = new Writer({ turn, record() {} });
  const runs = Object.create(Runs.prototype);
  const folder = process.cwd();
  const model = new ChatGPTTurn({ workspace: folder, emit: event => writer.handle(event), finish() {} });
  const item = { type: "fileChange", id: "edit" };
  model.notification("item/started", { item: { ...item, status: "inProgress", changes: [{ path: "a.txt" }] } });
  model.notification("item/completed", { item: { ...item, status: "completed", changes: [] } });
  assert.deepEqual([...runs.edited({ turn })], []);
  new Writer({ turn: own, record() {} }).tool({ name: "write", id: "other", state: "succeeded", path: "a.txt" });
  assert.ok(runs.shared({ turn: own, folder, others: new Set([{ turn, folder }]) }).shared.has("a.txt"));
});

test("an empty completion beyond the activity limit still protects a parallel writer", () => {
  const turn = { agent_activity: Array.from({ length: 400 }, (_, i) => ({ id: String(i) })) };
  const writer = new Writer({ turn, record() {} });
  const runs = Object.create(Runs.prototype);
  const folder = process.cwd();
  const model = new ChatGPTTurn({ workspace: folder, emit: event => writer.handle(event), finish() {} });
  const item = { type: "fileChange", id: "edit" };
  model.notification("item/started", { item: { ...item, status: "inProgress", changes: [{ path: "a.txt" }] } });
  assert.equal(writer.unsaved.size, 1);
  model.notification("item/completed", { item: { ...item, status: "completed", changes: [] } });
  assert.deepEqual([...runs.edited({ turn, writer })], []);
  const own = { agent_activity: [] };
  new Writer({ turn: own, record() {} }).tool({ name: "write", id: "other", state: "succeeded", path: "other.txt" });
  assert.ok(runs.shared({ turn: own, folder, others: new Set([{ turn, writer, folder }]) }).shared.has("other.txt"));
});

test("undo leaves a person's root file alone when the command changed folders with a quoted cd", async (t) => {
  const { app, ask, back, read, write } = await answered(t, { "index.js": "before", "src/index.js": "before" }, null);
  const finish = app.changes.finish.bind(app.changes);
  app.changes.finish = (job, edited, evidence, ...rest) => {
    write("index.js", "person");
    const commands = evidence.commands.map(command => ({ ...command, text: "'cd' src && touch index.js" }));
    return finish(job, edited, { ...evidence, commands }, ...rest);
  };
  const turn = await ask('run {"src/index.js":"answer"}');
  const outcome = how(await back(null, turn));
  assert.equal(read("index.js"), "person");
  assert.equal(outcome["index.js"], "shared");
});

for (const [commandText, input = "a.txt"] of [
  ["git diff -- a.txt"], ["diff a.txt c.txt"], ["node --test a.test.js", "a.test.js"], ["python3 a.py", "a.py"],
  ["node a.js", "a.js"], ["pytest a.py", "a.py"], ["node --import ./x.mjs --test a.test.js", "a.test.js"],
  ["sed -ne 1p a.txt && touch b.txt"], ["sed -E -n 1p a.txt && touch b.txt"], ["sed --quiet 1p a.txt && touch b.txt"],
  ["touch b.txt # a.txt"], ["cat a.txt && touch b.txt"], ["sed -n 1,20p a.txt && touch b.txt"], ["'cat' a.txt && touch b.txt"],
]) {
  test(`undo leaves a personal save alone when the command only mentions it: ${commandText}`, async (t) => {
    const { app, ask, back, read, write } = await answered(t, { [input]: "before", "b.txt": "before" }, null);
    const finish = app.changes.finish.bind(app.changes);
    app.changes.finish = (job, edited, evidence, ...rest) => {
      write(input, "person");
      const commands = evidence.commands.map(command => ({ ...command, text: commandText }));
      return finish(job, edited, { ...evidence, commands }, ...rest);
    };
    const turn = await ask('run {"b.txt":"answer"}');
    const outcome = how(await back(null, turn));
    assert.equal(read(input), "person");
    assert.equal(outcome[input], "shared");
  });
}

test("a warm side chat sees undo and the latest pending text without changing its parent", async (t) => {
  const { plain, server, chat, app, drivers, ask, back, read } = await answered(t, { "a.txt": "old" }, { "a.txt": "new" });
  const side = (await plain.ask("POST", `/agent/chats/${chat}/side`, {})).json.chat_id;
  await ask("first aside", {}, side);
  await back();
  assert.equal(read("a.txt"), "old");
  await ask("after undo", {}, side);
  assert.match(drivers.claude.log.at(-1).text, /took back these changes[^]*a\.txt[^]*after undo/);
  const active = server.request("POST", "/agent", question(chat, "hush and long"));
  await until(() => active.text().includes("Hello"));
  app.runs.keep(app.runs.running.get(chat));
  await ask("while working", {}, side);
  assert.match(drivers.claude.log.at(-1).text, /still working on this message: hush and long[^]*written so far:\nHello[^]*while working/);
  assert.equal(app.store.get(chat).turn_count, 2);
  assert.ok(app.runs.running.has(chat));
  app.runs.stopAll();
});

test("archive: undo keeps the previous file through a clock change", async t => {
  const { editor } = await import("./open_editor.mjs");
  const { uptime } = await import("node:os");
  const { at, app, read, back } = await answered(t, { "a.txt": "base" }, { "a.txt": "next" });
  const flush = await editor(t, at("a.txt"));
  await back();
  assert.equal(read("a.txt"), "base");
  const later = Date.now() + (uptime() + 172800) * 1000;
  t.mock.method(Date, "now", () => later);
  const copies = app.runs.projects.copies;
  await copies.tidy(new Set());
  await flush();
  assert.ok(fs.readdirSync(copies.recovery(), { recursive: true, withFileTypes: true })
    .some(e => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name), "utf8") === "late"));
});
