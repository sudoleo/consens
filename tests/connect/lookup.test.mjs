/** The list behind an "@": what it finds first, and what nobody ever hears of. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { Lookup, LIMITS, best, names } from "../../connect/lookup.mjs";
import { bundle } from "../../scripts/build_connect.mjs";
import { Browser } from "./browser.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

function project(t, files) {
  const folder = path.join(fs.realpathSync.native(tempDir(t)), "shop");
  fs.mkdirSync(folder);
  const write = (name, text = "x") => { const file = path.join(folder, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { folder, write, home: path.dirname(folder) };
}
const paths = (found) => found.map(({ path: name, folder }) => (folder ? `${name}/` : name));
const list = (...all) => all.map((name) => (name.endsWith("/") ? { path: name.slice(0, -1), folder: true } : { path: name }));
const patient = { limits: { walk: 60_000, answer: 60_000 } };

test("the name comes before the path, whole words before letters, and a slash asks for the path", () => {
  const all = list("app/", "app/main.js", "src/happy.js", "src/app.js", "src/my-app.js", "docs/a/p/p.md", "README.md");
  assert.deepEqual(paths(best(all, "app").files), ["app/", "src/app.js", "src/my-app.js", "src/happy.js", "app/main.js", "docs/a/p/p.md"]);
  assert.deepEqual(paths(best(all, "app/").files), ["app/", "app/main.js"]);
  assert.deepEqual(paths(best(all, "src/ap").files)[0], "src/app.js");
  assert.deepEqual(paths(best(all, "rdm").files), ["README.md"]);
  assert.deepEqual(paths(best(all, "zz").files), []);
  assert.deepEqual(paths(best(all, "").files), ["app/", "README.md"], "without a word what lies at the top, folders first");
  assert.deepEqual(best(all, "", 1), { files: [{ path: "app", folder: true }], more: true });
  assert.deepEqual(paths(best(list("Büro Köln.md".normalize("NFD")), "bürok").files).length, 1, "a Mac writes its letters in two parts");
});

test("nothing that git ignores, that holds keys or that belongs to a program is named", (t) => {
  const { folder, home } = project(t, {
    ".gitignore": "*.log\n/build/\n!keep.log\n", ".git/config": "x", ".git/info/exclude": "mine.txt\n",
    "a.js": "", "a.log": "", "keep.log": "", "build/out.js": "", "mine.txt": "", "sub/.gitignore": "tmp\n", "sub/tmp/x.js": "", "sub/build/y.js": "",
    ".env": "", ".env.example": "", "id_rsa": "", "certs/server.pem": "", "credentials.json": "", ".ssh/config": "", ".aws/config": "", ".claude/settings.json": "",
    "node_modules/x/index.js": "", "venv/bin/x": "",
    // Windows knows no such name.
    ...(process.platform === "win32" ? {} : { "with \"quote.js": "" }),
  });
  const found = names(folder, { home });
  assert.deepEqual(paths(found.names).sort(), [".env.example", ".gitignore", "a.js", "certs/", "keep.log", "sub/", "sub/.gitignore", "sub/build/", "sub/build/y.js"]);
  assert.equal(found.whole, true);
});

test("what a game engine or a toolchain makes is not named, only beside its project", (t) => {
  const { folder, home } = project(t, {
    "game/ProjectSettings/a.txt": "", "game/Assets/Logs/b.cs": "", "game/Library/c": "", "game/Builds/d": "",
    "app/App.xcodeproj/project.pbxproj": "", "app/build/e.o": "", "notes/Library/f.md": "",
  });
  assert.deepEqual(paths(names(folder, { home }).names).filter((name) => !name.endsWith("/")).sort(), ["app/App.xcodeproj/project.pbxproj", "game/Assets/Logs/b.cs", "game/ProjectSettings/a.txt", "notes/Library/f.md"]);
});

test("a folder further down keeps the rules of its repository, unless that ignores the whole folder", (t) => {
  const { folder, home } = project(t, { ".gitignore": "dist\nplay\n", ".git/HEAD": "x", "web/a.js": "", "web/dist/b.js": "", "play/c.js": "", "play/dist/d.js": "" });
  assert.deepEqual(paths(names(path.join(folder, "web"), { home }).names), ["a.js"]);
  assert.deepEqual(paths(names(path.join(folder, "play"), { home }).names).sort(), ["c.js", "dist/", "dist/d.js"]);
});

test("a link is neither named nor followed", posix, (t) => {
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, "secret.txt"), "x");
  const { folder, home } = project(t, { "a.js": "" });
  fs.symlinkSync(outside, path.join(folder, "out"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(folder, "one.txt"));
  assert.deepEqual(paths(names(folder, { home }).names), ["a.js"]);
  fs.symlinkSync(outside, path.join(home, "door"));
  assert.deepEqual(names(path.join(home, "door"), { home }).names, [], "a link in the place of the folder itself");
});

test("too much or too slow costs what lies deepest", (t) => {
  const { folder, home } = project(t, { "a/b/c/deep.js": "", "top.js": "" });
  assert.deepEqual(names(folder, { home, limits: { ...LIMITS, names: 2 } }), { names: [{ path: "a", folder: true }, { path: "top.js" }], whole: false });
  let now = 0;
  const slow = names(folder, { home, limits: { ...LIMITS, walk: 15 }, clock: () => now += 10 });
  assert.deepEqual([paths(slow.names), slow.whole], [["a/", "top.js"], false]);
});

test("the thread answers from its list, sees a new file soon, and ends by itself", async (t) => {
  const { folder, write, home } = project(t, { "one.js": "" });
  const lookup = new Lookup({ home, limits: { ...patient.limits, fresh: -1, idle: 300 } });
  t.after(() => lookup.stop());
  assert.deepEqual(await lookup.find(folder, "js"), { files: [{ path: "one.js" }], more: false });
  write("two.js");
  assert.deepEqual(paths((await lookup.find(folder, "js")).files), ["one.js", "two.js"]);
  assert.equal(lookup.threads.size, 1);
  await until(() => lookup.threads.size === 0);
  assert.equal((await lookup.find(folder, "two")).files.length, 1, "and it begins again");
});

test("a thread that says nothing, that dies or that cannot begin is an empty list", async () => {
  const worker = Object.assign(new EventEmitter(), { postMessage() {}, unref() {}, terminate() { this.emit("exit"); } });
  const lookup = new Lookup({ limits: { answer: 20, threads: 1 }, start: () => worker });
  assert.deepEqual(await lookup.find("/a", "x"), { files: [], more: false });
  const open = lookup.find("/a", "x");
  worker.emit("exit");
  assert.deepEqual(await open, { files: [], more: false });
  const logged = [];
  const none = new Lookup({ start: () => { throw new Error("no thread"); }, log: (...line) => logged.push(line) });
  assert.deepEqual(await none.find("/a/secret", "x"), { files: [], more: false });
  assert.ok(!JSON.stringify(logged).includes("secret"));
});

test("only so many folders are kept in mind", async (t) => {
  const lookup = new Lookup({ limits: { ...patient.limits, threads: 2 } });
  t.after(() => lookup.stop());
  const all = [1, 2, 3].map(() => project(t, { "a.js": "" }).folder);
  for (const folder of all) await lookup.find(folder, "a");
  assert.deepEqual([...lookup.threads.keys()], all.slice(1));
});

test("built into one file it still has its thread", async (t) => {
  const { folder, home } = project(t, { "a.js": "" });
  const file = path.join(tempDir(t), "consens.mjs");
  fs.writeFileSync(file, await bundle());
  const lookup = new Lookup({ home, ...patient, start: (data) => new Worker(file, { workerData: data }) });
  t.after(() => lookup.stop());
  assert.deepEqual((await lookup.find(folder, "a")).files, [{ path: "a.js" }]);
});

test("a large project does not hold up the program", async (t) => {
  const { folder, home } = project(t, { ".gitignore": "*.log\n" });
  for (let dir = 0; dir < 100; dir += 1) {
    fs.mkdirSync(path.join(folder, `d${dir}`));
    for (let file = 0; file < 100; file += 1) fs.writeFileSync(path.join(folder, `d${dir}`, `file${file}.js`), "");
  }
  const lookup = new Lookup({ home, ...patient });
  t.after(() => lookup.stop());
  let longest = 0, last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1);
  const { files, more } = await lookup.find(folder, "d42/file7");
  clearInterval(beat);
  assert.equal(files[0].path, "d42/file7.js");
  assert.equal(more, false);
  t.diagnostic(`longest pause ${longest.toFixed(1)} ms`);
});

test("a chat finds files where it works, and only as long as it may work there", async (t) => {
  const { server, app, browser, project: at, folder } = await granted(t);
  fs.writeFileSync(path.join(at, "kontakt.html"), "x");
  const chat = await newChat(server);
  const line = `/agent/chats/${chat}/find`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const found = await server.ask("POST", line, { words: "kont" });
  assert.deepEqual(found.json.files, [{ path: "kontakt.html" }]);
  assert.ok(!found.text.includes(path.basename(at)), "never where the folder lies");
  assert.equal((await server.ask("POST", line, { words: 3 })).status, 422);
  assert.equal((await server.ask("POST", `/agent/chats/${"0".repeat(32)}/find`, { words: "" })).status, 404);
  app.access.removeFolder(folder);
  assert.deepEqual((await server.ask("POST", line, { words: "kont" })).json, { files: [], more: false });
});

test("before the first message only an approved browser finds files, and only in a folder of the list", async (t) => {
  const { server, app, browser, project: at, folder } = await granted(t);
  fs.writeFileSync(path.join(at, "kontakt.html"), "x");
  const line = `/access/folders/${folder}/find`;
  assert.deepEqual((await browser.send(server, `POST ${line}`, { words: "kont" })).json.files, [{ path: "kontakt.html" }]);
  assert.equal((await server.ask("POST", line, { words: "kont" })).json.code, "proof_required");
  assert.equal((await (await Browser.make("Evil")).send(server, `POST ${line}`, { words: "" })).json.code, "device_unknown");
  assert.deepEqual((await browser.send(server, "POST /access/folders/0123456789ab/find", { words: "" })).json.files, []);
  app.access.grant("own");
  assert.deepEqual((await browser.send(server, `POST ${line}`, { words: "kont" })).json.files, []);
});

test("a chat in its own folder finds what was made there, a helper's chat nothing", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "Part", task: "hi" }])}`));
  fs.writeFileSync(path.join(app.store.get(chat).folder, "report.md"), "x");
  assert.deepEqual((await server.ask("POST", `/agent/chats/${chat}/find`, { words: "rep" })).json.files, [{ path: "report.md" }]);
  const [child] = app.store.children(chat);
  assert.deepEqual((await server.ask("POST", `/agent/chats/${child.id}/find`, { words: "rep" })).json.files, []);
});

test("the files of a chat and the search through all chats answer for themselves, and one on the side gets no files", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "Wo liegt der Bericht?"));
  fs.writeFileSync(path.join(app.store.get(chat).folder, "bericht.md"), "x");
  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual((await server.ask("POST", `/agent/chats/${chat}/find`, { words: "bericht" })).json, { files: [{ path: "bericht.md" }], more: false });
    assert.deepEqual((await server.ask("POST", "/bookmarks/search", { query: "bericht" })).json.results.map(({ bookmark_id: id }) => id), [chat]);
  }
  const { chat_id: side } = (await server.ask("POST", `/agent/chats/${chat}/side`, {})).json;
  const refused = await server.ask("POST", `/agent/chats/${side}/find`, { words: "bericht" });
  assert.ok(refused.status >= 400);
  assert.ok(!refused.text.includes("bericht.md"));
});

test("only an approved browser receives the local favicon, links and arbitrary files stay private", async (t) => {
  const { server, app, browser, project: root, folder } = await granted(t);
  const line = `/access/folders/${folder}/icon`;
  const ask = async (dark = false) => (await browser.send(server, `POST ${line}`, { dark, path: "../private.png" })).json.image;
  const png = fs.readFileSync("static/favicon.png");
  const file = path.join(root, "static", "favicon.png");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, png);
  assert.equal((await server.ask("POST", line, {})).json.code, "proof_required");
  assert.equal((await (await Browser.make("Other")).send(server, `POST ${line}`, {})).json.code, "device_unknown");
  assert.equal(await ask(), "data:image/png;base64," + png.toString("base64"));
  fs.copyFileSync("static/favicon-dark.png", path.join(root, "static", "favicon-dark.png"));
  assert.equal(await ask(true), "data:image/png;base64," + fs.readFileSync("static/favicon-dark.png").toString("base64"));
  fs.writeFileSync(file, Buffer.concat([png, Buffer.alloc(65536)]));
  assert.equal(await ask(), "");
  fs.writeFileSync(file, "<svg onload='alert(1)'></svg>");
  assert.equal(await ask(), "");
  if (process.platform !== "win32") {
    fs.unlinkSync(file);
    fs.symlinkSync(path.resolve("static/favicon.png"), file);
    assert.equal(await ask(), "");
  }
  app.access.grant("own");
  assert.equal(await ask(true), "");
});

test("a broad search ranks only the places it can show, including ties and late hits", () => {
  const all = list(...Array.from({ length: 3000 }, (_, i) => `dir${3000 - i}/app.js`), "app.js");
  const sort = Array.prototype.sort;
  let largest = 0;
  let result;
  try {
    Array.prototype.sort = function (...args) {
      largest = Math.max(largest, this.length);
      return sort.apply(this, args);
    };
    result = best(all, "app", 4);
  } finally {
    Array.prototype.sort = sort;
  }
  assert.deepEqual(paths(result.files), ["app.js", "dir1/app.js", "dir10/app.js", "dir100/app.js"]);
  assert.equal(result.more, true);
  assert.ok(largest <= 4);
});

test("nested ignore rules apply only below their own folder, in order", (t) => {
  const { folder, home } = project(t, {
    ".gitignore": "*.log\n/deep/a/b/no.txt\n", "deep/.gitignore": "!a/b/yes.log\n",
    "deep/a/b/yes.log": "", "deep/a/b/no.txt": "", "else/a/b/yes.log": "", "else/a/b/no.txt": "",
  });
  const files = paths(names(folder, { home }).names).filter((name) => /\.(log|txt)$/.test(name));
  assert.deepEqual(files.sort(), ["deep/a/b/yes.log", "else/a/b/no.txt"]);
});
