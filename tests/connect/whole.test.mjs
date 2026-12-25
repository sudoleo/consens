/** One of the plans reads all a branch brings along, on a click: what it gets, where its marks go, and when they are out of date. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

import { patched } from "../../connect/repository.mjs";
import { granted, newChat, question, until } from "./helpers.mjs";

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.invalid", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.invalid" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();
const CHATGPT = "plan:chatgpt:gpt-test";
let clicks = 0;
const click = (more = {}) => ({ model_id: CHATGPT, client_request_id: `whole-${clicks += 1}`, ...more });

/** A branch two answers of two chats changed, and a person one file. */
async function branch(t, options = {}) {
  const setup = await granted(t, options);
  const { server, browser, project: shop, folder, app } = setup;
  put(path.join(shop, "price.js"), "export const vat = 0.19;\nexport const price = (net) => net * (1 + vat);\n");
  put(path.join(shop, "notes.txt"), "eins\nzwei\n");
  put(path.join(shop, "alt.txt"), "weg damit\n");
  git(shop, "init", "-q", "-b", "main");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "Anfang");
  git(shop, "switch", "-qc", "feat/x");
  const project = { id: folder, access: "folder" };
  const chats = [await newChat(server), await newChat(server)];
  for (const [index, chat] of chats.entries()) {
    const said = await browser.send(server, "POST /agent", question(chat, `edit, Aufgabe ${index + 1}`, { project }));
    assert.equal(said.frames.at(-1).type, "final");
  }
  put(path.join(shop, "price.js"), "export const vat = 0.2;\nexport const price = (net) => net * (1 + vat);\n");
  const at = `/agent/chats/${chats[0]}/git`;
  const stand = async (chat = chats[0]) => (await browser.send(server, `POST /agent/chats/${chat}/git`, {})).json.repositories[0];
  const ask = (more) => browser.send(server, `POST ${at}/review`, click(more));
  const ended = () => until(() => app.runs.idle);
  return { ...setup, shop, chats, stand, ask, ended };
}

test("Git's text of several files is taken apart by its own line counts", () => {
  const text = "diff --git a/a b.js b/a b.js\n--- a/a b.js\t\n+++ b/a b.js\t\n@@ -3,3 +3,4 @@ function x() {\n one\n--- a/looks like a header\n+++ b/so does this\n+two\n three\n\\ No newline at end of file\n@@ -40 +41 @@\n-old\r\n+new\r\n"
    + "diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\ndiff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n";
  assert.deepEqual([...patched(text)], [["a b.js", "@@ line 3\n one\n--- a/looks like a header\n+++ b/so does this\n+two\n three\n@@ line 41\n-old\n+new"], ["gone.txt", "@@ line 0\n-bye"]]);
  assert.equal(patched("").size, 0);
});

test("a reviewer reads all of the branch with what each answer was asked, and its marks stand at file and line", async (t) => {
  const { drivers, shop, chats, stand, ask, ended, app, paths } = await branch(t);
  put(path.join(shop, ".env"), "TOKEN=abc\n");
  put(path.join(shop, "größe neu.txt"), "eins\nsk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
  put(path.join(shop, "logo.png"), Buffer.from([0x89, 0x50, 0, 1, 2]));
  drivers.chatgpt.whole = ({ changes }) => [
    { entry: changes.find((one) => one.path === "price.js").entry, code: "+export const vat = 0.2;", kind: "doubtful", note: "Der andere Text sagt 19 Prozent." },
    { entry: changes.find((one) => one.path === "notes.txt").entry, kind: "incomplete", note: "Die Überschrift fehlt." },
    { quote: "irgendwo", kind: "doubtful", note: "Ohne Ort." }];
  assert.equal((await stand()).review.whole, undefined);
  assert.deepEqual((await ask()).json, { status: "running" });
  await ended();
  const [asked] = drivers.chatgpt.log;
  const { branch: name, goes_into: into, answers, changes, not_shown: hidden } = JSON.parse(asked.text);
  assert.deepEqual([name, into, hidden.sort()], ["feat/x", "main", [".env", "logo.png"]]);
  assert.deepEqual(answers.map(({ answer, asked: words, answered, files }) => [answer, words, Boolean(answered), files.includes("notes.txt")]), [[1, "edit, Aufgabe 1", true, true], [2, "edit, Aufgabe 2", true, true]]);
  const by = Object.fromEntries(changes.map((one) => [one.path, one]));
  assert.deepEqual([by["notes.txt"].changed_by, by["price.js"].changed_by, by["alt.txt"].deleted], [[1, 2], undefined, true]);
  assert.match(by["price.js"].lines, /^@@ line 1\n-export const vat = 0\.19;\n\+export const vat = 0\.2;\n export const price/);
  assert.match(by["größe neu.txt"].lines, /^\+eins\n\+\[removed\]$/);
  assert.equal(changes[0].changed_by.length, 2, "what several answers touched comes first");
  assert.ok(!asked.text.includes("TOKEN") && !asked.text.includes(shop) && asked.instructions.includes("contradict"));
  assert.deepEqual([asked.review, asked.commands, asked.workspace.startsWith(paths.files)], [true, false, false]);
  for (const chat of chats) {
    const { review } = await stand(chat);
    assert.deepEqual([review.whole.status, review.whole.by, review.whole.read, review.whole.left.map(({ path: one, why }) => [one, why]).sort(), review.whole.changed], ["succeeded", "OpenAI", changes.length, [[".env", "keys"], ["logo.png", "no_text"]], 0], "also from the other chat");
    assert.deepEqual(review.open.map(({ file, line, note }) => [file, line, note]), [["price.js", 1, "Der andere Text sagt 19 Prozent."], ["notes.txt", undefined, "Die Überschrift fehlt."], ["", undefined, "Ohne Ort."]]);
  }
  assert.deepEqual(app.store.turnsAfter(chats[0], 0).map(({ agent_review: review }) => review), [undefined], "no answer counts as checked for it");
});

test("no text of what goes out holds a key, and the marks still stand at the file and line as they are", async (t) => {
  const key = (letter) => `sk-ant-api03-${letter.repeat(32)}`;
  const { server, browser, drivers, shop, chats, folder, stand, ask, ended } = await branch(t);
  const project = { id: folder, access: "folder" };
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, `edit ${key("a")}`, { project }));
  git(shop, "add", ".");
  git(shop, "commit", "-qm", `use ${key("b")}`);
  // Cut off as titles are, only the beginning of a key is left of these.
  await browser.send(server, "POST /agent", question(await newChat(server), `edit ${"wort ".repeat(20)}${key("h")}`, { project }));
  git(shop, "commit", "--allow-empty", "-qm", `${"wort ".repeat(29)}${key("i")}`);
  git(shop, "remote", "add", "origin", "https://example.invalid/shop.git");
  git(shop, "update-ref", `refs/remotes/origin/${key("c")}`, "main");
  git(shop, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${key("c")}`);
  git(shop, "switch", "-qc", `feat/${key("d")}`);
  const named = `${key("e")}.txt`;
  put(path.join(shop, named), `eins\nzwei ${key("f")}\ndrei\n`);
  put(path.join(shop, `${key("g")}.png`), Buffer.from([0x89, 0x50, 0, 1, 2]));
  let seen;
  drivers.chatgpt.whole = ({ changes }) => {
    seen = changes.find(({ lines = "" }) => lines.includes("+zwei"));
    return [{ entry: seen.entry, code: "+zwei [removed]", kind: "doubtful", note: "Hier." }, { entry: seen.entry, code: "+drei", kind: "doubtful", note: "Dort." }];
  };
  assert.deepEqual((await ask()).json, { status: "running" });
  await ended();
  const { text } = drivers.chatgpt.log.at(-1);
  for (const letter of "abcdefg") assert.ok(!text.includes(key(letter)), letter);
  assert.ok(!text.includes("sk-ant"));
  const told = JSON.parse(text);
  assert.deepEqual([told.branch, told.goes_into, told.commits.at(-1), seen.path, told.not_shown], ["feat/[removed]", "[removed]", "use [removed]", "[removed].txt", ["[removed].png"]]);
  assert.ok(told.answers.some(({ conversation, asked }) => conversation === "edit [removed]" && asked === "edit [removed]"));
  const { review: { whole, open } } = await stand(chats[0]);
  assert.deepEqual([whole.status, whole.changed], ["succeeded", 0]);
  assert.deepEqual(open.map(({ file, line, note }) => [file, line, note]), [[named, 2, "Hier."], [named, 3, "Dort."]]);
});

test("whatever changes afterwards shows the result as out of date, committing does not", async (t) => {
  const { shop, stand, ask, ended, drivers } = await branch(t);
  drivers.chatgpt.whole = ({ changes }) => ["price.js", "notes.txt"].map((name) => ({ entry: changes.find((one) => one.path === name).entry, kind: "doubtful", note: name }));
  await ask();
  await ended();
  const now = async () => { const { whole, open } = (await stand()).review; return [whole?.changed, open.map(({ note }) => note)]; };
  assert.deepEqual(await now(), [0, ["price.js", "notes.txt"]]);
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "alles");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(shop, "price.js"), later, later);
  assert.deepEqual(await now(), [0, ["price.js", "notes.txt"]], "the same content under a new date");
  put(path.join(shop, "price.js"), "export const vat = 0.21;\n");
  put(path.join(shop, "dazu.txt"), "x\n");
  assert.deepEqual(await now(), [2, ["notes.txt"]], "one was changed and one came in addition");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "mehr");
  git(shop, "switch", "-qc", "feat/y");
  assert.deepEqual(await now(), [undefined, []], "another branch");
});

test("one check of a branch at a time, stopped by its request, and cut off by an end of the program", async (t) => {
  const { app, server, browser, chats, stand, ask, ended, drivers } = await branch(t);
  const edit = await browser.send(server, "POST /agent", question(chats[0], "edit, dann pause", { project: app.store.get(chats[0]).project }));
  assert.equal(edit.frames.at(-1).type, "final");
  const first = click();
  const send = (body, chat = chats[0]) => browser.send(server, `POST /agent/chats/${chat}/git/review`, body);
  await send(first);
  await until(() => drivers.chatgpt.log.length);
  assert.deepEqual([(await send(click())).json, (await send(click(), chats[1])).json], [{ status: "running" }, { status: "running" }]);
  assert.equal(drivers.chatgpt.log.length, 1);
  await server.ask("POST", `/agent/chats/${chats[0]}/requests/${first.client_request_id}/stop`, {});
  await ended();
  assert.equal((await stand()).review.whole.status, "cancelled");
  await send(first);
  assert.ok(app.runs.idle, "the same click again begins nothing");
  await send(click());
  await until(() => drivers.chatgpt.log.length === 2);
  const file = path.join(app.store.path(chats[0]), "whole.json");
  const running = fs.readFileSync(file, "utf8");
  await server.ask("POST", `/agent/chats/${chats[0]}/requests/${JSON.parse(running)[""].review.request_id}/stop`, {});
  await ended();
  // A hard end leaves it as it was.
  fs.writeFileSync(file, running);
  const { status, failure } = (await stand()).review.whole;
  assert.deepEqual([status, failure], ["failed", { code: "interrupted" }]);
  await send(click());
  await until(() => drivers.chatgpt.log.length === 3);
  await app.stop();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8"))[""].review.audit.reviewers[0].failure.code, "interrupted");
});

test("nothing goes out without a right, a folder, a change or the operator's leave", async (t) => {
  const { server, app, browser, chats, ask, shop, folder, drivers } = await branch(t);
  const at = `/agent/chats/${chats[0]}/git/review`;
  assert.equal((await server.ask("POST", at, click())).json.code, "proof_required");
  assert.equal((await ask({ model_id: "agent:x" })).status, 422);
  assert.equal((await ask({ repository: "../x" })).json.code, "changes_gone");
  drivers.chatgpt.signedIn = false;
  await app.providers.refresh();
  assert.equal((await ask()).json.code, "signed_out");
  drivers.chatgpt.signedIn = true;
  await app.providers.refresh();
  app.checks.depths = [];
  assert.equal((await ask()).json.code, "not_possible");
  app.checks.depths = ["work"];
  git(shop, "stash", "-qu");
  assert.equal((await ask()).json.code, "changes_gone");
  git(shop, "stash", "pop", "-q");
  app.access.removeFolder(folder);
  assert.equal((await ask()).json.code, "folder_gone");
  assert.equal((await browser.send(server, `POST ${at}`, click({ client_request_id: "" }))).status, 422);
  assert.equal(drivers.chatgpt.log.length, 0);
});

test("a change too large to be read says what was left out", async (t) => {
  const { shop, stand, ask, ended, drivers } = await branch(t);
  const lines = (count, words) => Array.from({ length: count }, (_, index) => `${words} ${index}`).join("\n");
  for (let index = 0; index < 8; index += 1) put(path.join(shop, `teil-${index}.js`), lines(1500, `const eine_zeile_code_${index} =`));
  put(path.join(shop, "package-lock.json"), lines(900, "schloss"));
  put(path.join(shop, "daten.csv"), lines(20_001, "x"));
  await ask();
  await ended();
  const { whole } = (await stand()).review;
  const asked = JSON.parse(drivers.chatgpt.log[0].text);
  assert.ok(drivers.chatgpt.log[0].text.length < 260_000);
  assert.deepEqual([whole.total, whole.read + whole.left.length, whole.part.length > 0], [14, 14, true]);
  assert.equal(whole.left.find((one) => one.path === "daten.csv").why, "large");
  assert.equal(whole.left.find((one) => one.path === "package-lock.json").why, "room", "what a program wrote is read last");
  assert.deepEqual(asked.not_shown.sort(), whole.left.map((one) => one.path).sort());
});
