/** Taking back what an answer changed in the person's files: only what is still the answer's, only on their click, and back again. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { sumOf } from "../../connect/exchange.mjs";
import { identityOf } from "../../connect/identity.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { Undo, begin, entry, overlap, trim } from "../../connect/undo.mjs";
import { FakeServer, Painter, computer, fullDisk, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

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

const calls = (...list) => `use ${JSON.stringify(list)}`;
const part = (task) => ({ tasks: [{ title: "Part", task }] });
const edit = (files) => `write ${JSON.stringify(files)}`;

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
  patient(app);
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
  patient(app);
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
