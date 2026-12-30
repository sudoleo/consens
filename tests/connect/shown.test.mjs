/** Pictures an answer names: read from where the chat may look, kept as they were, and put where the words have them. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { Writer } from "../../connect/frames.mjs";
import { Runs } from "../../connect/runs.mjs";
import { namedPictures, WorkLog } from "../../connect/worklog.mjs";
import { ChatTools } from "../../connect/chats_tool.mjs";
import { converted, pictureOf, svgSize } from "../../connect/picture_file.mjs";
import { Shown } from "../../connect/shown.mjs";
import { ShowTool } from "../../connect/show_tool.mjs";
import { reviewMaterial } from "../../connect/review.mjs";
import { MAX_FILE } from "../../connect/workspace.mjs";
import { computer, granted, newChat, png, question, tempDir } from "./helpers.mjs";

test("a picture is told by its bytes, with the size it is drawn at", () => {
  assert.deepEqual(pictureOf(png(30, 20)), { mime: "image/png", ending: "png", width: 30, height: 20 });
  const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([10, 0, 5, 0]), Buffer.alloc(30)]);
  assert.deepEqual(pictureOf(gif), { mime: "image/gif", ending: "gif", width: 10, height: 5 });
  const frame = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 100, 0, 200, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const jpeg = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, frame]);
  assert.deepEqual(pictureOf(jpeg(Buffer.from([0xff, 0xe0, 0, 8, 1, 2, 3, 4, 5, 6]))), { mime: "image/jpeg", ending: "jpg", width: 200, height: 100 });
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from("Exif\0\0MM\0*\0\0\0\x08", "latin1"), Buffer.from([0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0])]);
  assert.deepEqual(pictureOf(jpeg(exif)), { mime: "image/jpeg", ending: "jpg", width: 100, height: 200 }, "a phone's photo stands upright");
  const webp = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8X", "latin1"), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 99, 0, 0, 49, 0, 0])]);
  assert.deepEqual(pictureOf(webp), { mime: "image/webp", ending: "webp", width: 100, height: 50 });
  for (const none of ["hello, this is a text of some length", "<html><svg></svg></html>", `<!DOCTYPE svg [<!ENTITY a "b">]><svg></svg>`, ""]) assert.equal(pictureOf(Buffer.from(none)), null, none);
});

test("an SVG has the size the page draws it at", () => {
  const { cases } = JSON.parse(fs.readFileSync(new URL("../fixtures/svg_sizes.json", import.meta.url)));
  for (const [source, size] of cases) {
    const found = svgSize(source);
    assert.deepEqual(found && [found.width, found.height], size, source.slice(0, 100));
  }
});

function shelf(t, { all = false } = {}) {
  const folder = fs.realpathSync(tempDir(t));
  const files = [];
  const bytes = new Map();
  const store = {
    get: () => ({}), files: () => files.map(({ file }) => file), bytes: (_chat, id) => bytes.get(id),
    saveFile: (_chat, file, data) => { files.push({ file }); bytes.set(file.id, data); }, dropFile() {},
  };
  const about = { folder, all, roots: [folder], tmp: folder };
  const make = (id = "t1") => {
    const turn = { id, chat_id: "c", assistant_response: "", agent_activity: [], agent_settings: {} };
    const sent = [];
    const writer = new Writer({ turn, record: (type, data) => sent.push({ type, data }) });
    writer.pictures = new Shown({ store, chat: "c", turn, about: () => about, arrived: (file) => writer.arrived(file) });
    return { turn, writer, sent };
  };
  const put = (name, data = png(40, 30)) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), data); return path.join(folder, name); };
  return { folder, files, bytes, about, store, make, put, last: () => files.at(-1)?.file };
}

test("the final files include an image revised after its preview, only once per version", t => {
  const { make, put, files, bytes, folder, store } = shelf(t);
  const { writer, turn } = make();
  const first = png(30, 20), final = png(72, 60);
  for (const name of ["draft.png", "unchanged.png"]) {
    put(name, first);
    assert.ok(writer.pictures.show(name, "").picture);
  }
  put("draft.png", final);
  Runs.prototype.collect.call({ store }, { writer, turn, chat: "c" }, folder, new Map());
  assert.deepEqual(files.map(({ file }) => file.name), ["draft.png", "unchanged.png", "draft.png"]);
  assert.deepEqual([...bytes.values()], [first, first, final]);
});

test("a picture shown already is known again in a folder that has a second name", (t) => {
  const { make, put, files, folder, store } = shelf(t);
  const named = path.join(folder, "Shots"), other = path.join(folder, "SHOTS");
  put("Shots/a.png");
  if (!fs.existsSync(other)) return t.skip("this disk tells capital letters apart");
  const { writer, turn } = make();
  assert.ok(writer.pictures.show(path.join(named, "a.png"), "").picture);
  Runs.prototype.collect.call({ store }, { writer, turn, chat: "c" }, other, new Map());
  assert.equal(files.length, 1);
});

test("the words come in pieces, and the picture is there before them", (t) => {
  const { make, put, files, last } = shelf(t);
  put("shots/a b.png");
  const { turn, writer, sent } = make();
  for (const piece of ["Wow", "!", " Look:\n\n!", "[The new", " page](sho", "ts/a b.p", "ng", ")", "\n\nDone!"]) writer.text(piece);
  assert.equal(files.length, 1);
  const { origin, id, kind, turn_id: of, width, height, name } = last();
  assert.deepEqual([kind, of, width, height, name, origin], ["vm_file", "t1", 40, 30, "a b.png", { source: "vm", path: "shots/a b.png", caption: "The new page", ref: id.slice(0, 12) }]);
  assert.equal(turn.assistant_response, `Wow! Look:\n\n![The new page](picture:${origin.ref})\n\nDone`, "a last sign may still begin one");
  writer.end();
  assert.ok(turn.assistant_response.endsWith("Done!"));
  assert.equal(sent.filter(({ type }) => type === "delta").map(({ data }) => data.text).join(""), turn.assistant_response);
  const there = sent.findIndex(({ type }) => type === "resources");
  assert.deepEqual(sent[there].data.files, [last()]);
  assert.ok(there < sent.findIndex(({ data }) => data.text?.includes("picture:")));
});

test("every way a model writes it", (t) => {
  const { folder, make, put, files } = shelf(t);
  const at = put("out/Plan (1).png");
  put("b.svg", "<svg viewBox=\"0 0 200 100\"></svg>");
  const encoded = at.split("/").map(encodeURIComponent).join("/");
  for (const [said, caption] of [
    [`![x](${at})`, "x"], [`![x](<${at}>)`, "x"], [`![x](${pathToFileURL(at).href})`, "x"], [`![x](${encoded})`, "x"], ["![x](./out/Plan%20\\(1\\).png)", null], ["![x](out/Plan (1).png \"Der Plan\")", "x"],
    ["![](out/Plan (1).png 'Der Plan')", "Der Plan"], [`<img src="${at}" alt="Vor &amp; nach" width="300">`, "Vor & nach"], ["![a [b\\] c](b.svg?raw=true)", null], ["![A [new] one](b.svg)", "A [new] one"],
  ]) {
    const before = files.length;
    const { turn, writer } = make(`t${before}`);
    writer.text(`${said} end`);
    if (caption === null) continue;
    assert.equal(files.length, before + 1, said);
    assert.equal(files.at(-1).file.origin.caption, caption);
    assert.equal(turn.assistant_response, `![${caption.replace("[new]", "(new)")}](picture:${files.at(-1).file.origin.ref}) end`);
  }
  assert.ok(folder);
});

test("what is no picture of this chat stays a word of the text", (t) => {
  const { folder, make, put, files } = shelf(t);
  put("a.png");
  put("no.png", "not a picture, only called like one");
  const outside = path.join(tempDir(t), "out.png");
  fs.writeFileSync(outside, png(3, 3));
  if (process.platform !== "win32") fs.symlinkSync(outside, path.join(folder, "link.png"));
  const said = [
    "![x](https://example.com/a.png)", "![x](//example.com/a.png)", "![x](data:image/png;base64,AAAA)", "![x](javascript:1)", "![x](gone.png)", "![x](no.png)", "![x](link.png)", "![x](.)",
    "`![x](a.png)`", "```md\n![x](a.png)\n```", "- ~~~\n  ![x](a.png)\n  ~~~", "\\![x](a.png)", "![x] (a.png)", "![x", "[a](a.png)", "![x](picture:abcdefab)",
  ];
  for (const text of said) {
    const { turn, writer } = make();
    for (const letter of `${text}\n`) writer.text(letter);
    writer.end();
    assert.equal(turn.assistant_response, `${text}\n`, text);
  }
  for (const target of [outside, "../out.png"]) {
    const { turn, writer } = make();
    writer.text(`![x](${target})`);
    assert.match(turn.assistant_response, /outside the folders approved.*attach|außerhalb.*freigegebenen.*anhängen/);
    assert.doesNotMatch(turn.assistant_response, /out\.png/);
    assert.match(writer.pictures.show(target, "").why, /outside the folders approved.*attach/);
  }
  assert.equal(files.length, 0);
});

test("protected pictures explain the restriction in text, updates and the tool without sharing a file or its path", t => {
  const { make, files, put, about, folder } = shelf(t, { all: true });
  about.language = "de";
  const picture = put(".claude/worktrees/team/private.png");
  put(".git/private.png");
  put(".ssh/private.png");
  const targets = [picture, pathToFileURL(picture).href, ".git/private.png", "%2Essh/private.png", ".claude/worktrees/absent/private.png"];
  if (process.platform !== "win32") {
    fs.symlinkSync(picture, path.join(folder, "link.png"));
    targets.push("link.png");
  }
  for (const target of targets) {
    const { turn, writer } = make();
    for (const part of ["Before ![Photo](", target, ") after"]) writer.text(part);
    assert.match(turn.assistant_response, /^Before consens .*geschützt.*\.claude.*anhängen\. after$/);
    assert.doesNotMatch(turn.assistant_response, /private\.png|picture:|worktrees|!\[/);
    const aside = writer.pictures.aside(`<img src="${target}" alt="Photo">`);
    assert.match(aside.text, /geschützt.*anhängen/);
    assert.deepEqual(aside.pictures, []);
    assert.match(writer.pictures.show(target, "").why, /consens.*protected.*attach.*allowed.*Do not copy/);
  }
  assert.equal(files.length, 0);
  put("shots/ok.png");
  assert.ok(make().writer.pictures.show("shots/ok.png", "").picture);
  assert.equal(files.length, 1);
});

test("with the whole computer a picture from anywhere is shown", (t) => {
  const { make, files } = shelf(t, { all: true });
  const outside = path.join(tempDir(t), ".claude", "out.png");
  fs.mkdirSync(path.dirname(outside));
  fs.writeFileSync(outside, png(3, 3));
  make().writer.text(`![x](${outside})`);
  assert.equal(files.length, 1);
});

test("a picture stays as it was when its file becomes another one", (t) => {
  const { make, put, files, bytes } = shelf(t);
  const [old, now] = [png(10, 10, () => 1), png(12, 10, () => 9)];
  put("shot.png", old);
  const { writer, turn } = make();
  writer.text("![Before](shot.png) ");
  put("shot.png", now);
  writer.text("![After](shot.png)");
  assert.deepEqual(files.map(({ file }) => bytes.get(file.id)), [old, now]);
  assert.equal(turn.assistant_response, files.map(({ file }) => `![${file.origin.caption}](picture:${file.origin.ref})`).join(" "));
});

test("what was shown between two steps stays there, and is no second file in the answer", (t) => {
  const { make, put, files, last } = shelf(t);
  put("a.png");
  const { writer, turn, sent } = make();
  const words = "First look:\n\n![The page](a.png)\n\nI go on.";
  writer.text(words);
  writer.aside(words);
  const note = sent.findLast(({ data }) => data.kind === "progress").data;
  assert.equal(note.text, "First look:\n\nI go on.");
  assert.deepEqual(note.pictures, [{ id: last().id, width: 40, height: 30, title: "The page" }]);
  assert.equal(turn.assistant_response, "");
  writer.text("Here: ![The page](a.png)");
  assert.equal(files.length, 1);
  assert.equal(turn.assistant_response, `Here: ![The page](picture:${last().origin.ref})`);
  writer.text(" and again ![x](a.png)");
  assert.equal(files.length, 2, "two places need two files");
});

test("one the chat has already is shown again by its reference, also in a later answer", (t) => {
  const { make, files, store, last } = shelf(t);
  const seen = { id: "ab".repeat(16), name: "page.jpg", kind: "page_view", turn_id: "t1", origin: { source: "page", path: "https://www.consens.io/app" } };
  store.saveFile("c", seen, png(100, 50));
  const first = make();
  first.writer.text(`![The start](picture:${seen.id.slice(0, 12)})`);
  assert.deepEqual([last().kind, last().name, last().turn_id, last().origin.source, last().width], ["vm_file", "www.consens.io.jpg", "t1", "page", 100]);
  const { ref } = last().origin;
  const second = make("t2");
  second.writer.text(`![Again](picture:${ref})`);
  assert.equal(files.length, 3);
  assert.equal(last().turn_id, "t2");
  assert.notEqual(last().origin.ref, ref);
  // One an image model made has its place above the text.
  store.saveFile("c", { id: "cd".repeat(16), name: "Boot.jpg", kind: "made_image", turn_id: "t2", origin: { source: "made", ref: "i1xx", caption: "Boot" } }, png(5, 5));
  const third = make("t2");
  third.writer.text("Da: ![Boot](picture:cdcdcdcdcdcd)!");
  third.writer.end();
  assert.equal(third.turn.assistant_response, "Da: !");
  assert.equal(files.length, 4);
});

test("an answer that is cut off keeps no half of a picture", (t) => {
  const { make, put } = shelf(t);
  put("a.png");
  const { writer, turn } = make();
  writer.text("Look: ![The page](a.p");
  writer.end();
  assert.equal(turn.assistant_response, "Look: ");
});

test("one too large for the line, or of a kind only Apple shows, is made fit on a Mac", { skip: process.platform !== "darwin" }, (t) => {
  const folder = tempDir(t);
  const grain = randomBytes(3400 * 1700);
  const noise = png(3400, 1700, (x, y) => grain[y * 3400 + x]);
  assert.ok(noise.length > MAX_FILE);
  const { make, put, bytes, last } = shelf(t);
  put("big.png", noise);
  make().writer.text("![Big](big.png)");
  assert.ok(last() && last().size <= MAX_FILE && last().width === 3200, "smaller, and still sharp");
  assert.deepEqual(pictureOf(bytes.get(last().id)).width, 3200);
  const from = path.join(folder, "a.png");
  fs.writeFileSync(from, png(64, 32));
  spawnSync("/usr/bin/sips", ["-s", "format", "tiff", from, "--out", path.join(folder, "a.tiff")]);
  assert.equal(pictureOf(converted(fs.readFileSync(path.join(folder, "a.tiff")), MAX_FILE, folder)).width, 64);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["a.png", "a.tiff"]);
});

test("a picture that stands in the answer is not handed over below it once more", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const drawing = "<svg viewBox=\"0 0 200 100\"></svg>";
  await server.ask("POST", "/agent", question(chat, `save ${JSON.stringify({ "a.svg": drawing })}`));
  assert.equal((await server.ask("GET", `/files/${chat}`)).json.files.length, 1);
  await server.ask("POST", "/agent", question(chat, "pictured ![Plan](a.svg) "));
  const { json: { files } } = await server.ask("GET", `/files/${chat}`);
  assert.deepEqual(files.map(({ kind, mime, width, origin }) => [kind, mime, width, origin.caption]), [["vm_file", "image/svg+xml", undefined, undefined], ["vm_file", "image/svg+xml", 200, "Plan"]]);
});

test("in a project the answer shows a picture of it", async (t) => {
  const { server, app, browser, project, folder } = await granted(t);
  const chat = await newChat(server);
  fs.writeFileSync(path.join(project, "shot.png"), png(80, 60));
  await browser.send(server, "POST /agent", question(chat, "pictured Done:\n\n![Home](shot.png) ", { project: { id: folder, access: "folder" } }));
  const { json: { files } } = await server.ask("GET", `/files/${chat}`);
  assert.equal(files.length, 1);
  const words = `Done:\n\n![Home](picture:${files[0].origin.ref})Hello from the fake plan.`;
  assert.equal(app.runs.store.turn(chat, 1).assistant_response, words);
  assert.deepEqual(reviewMaterial(app.runs.store.turn(chat, 1), []).files, [`picture ${files[0].origin.ref}, shown in the answer where it is named`]);
});

test("an update with only pictures survives both ways of reading the chat", t => {
  const { make, put, files, folder } = shelf(t);
  const { writer, turn } = make();
  turn.question = "Show each one.";
  for (const name of ["a.png", "b.png"]) {
    put(name);
    writer.text(`![](${name})`);
    writer.aside(`![](${name})`);
  }
  const note = turn.agent_activity.find(item => item.kind === "progress");
  assert.equal(note.text, "");
  assert.equal(note.pictures.length, 2);
  const log = WorkLog.of(turn, folder, { said: true });
  const read = new ChatTools({ edited: () => [] }).told(turn, 1);
  for (const { file } of files) {
    const ref = `![](picture:${file.origin.ref})`;
    assert.ok(log.entries.some(entry => entry.said?.includes(ref)));
    assert.ok(read.includes(ref));
  }
});

test("a personal request shows the current and subsequent named pictures once in the same turn", t => {
  const { make, put, files } = shelf(t);
  const { writer, turn } = make();
  turn.question = "Lies a.png und dann b.png.";
  for (const name of ["a.png", "b.png", "other.png"]) put(name);
  const look = name => writer.preview(writer.pictures.inspected(name));
  const note = (text, from_agent = false) => writer.handle({ k: "note", id: String(turn.agent_activity.length), text, from_agent });
  look("a.png");
  look("notes.txt");
  note("Zeig mir immer ein Bild.", true);
  assert.equal(files.length, 0);
  note("zeig mir immer nen bild wenn du dir ein objekt anschaust");
  assert.equal(files.length, 1);
  look("a.png");
  look("other.png");
  look("b.png");
  writer.text("Hier ![B](b.png)");
  writer.aside("Hier ![B](b.png)");
  const shown = turn.agent_activity.flatMap(item => item.pictures || []);
  assert.equal(shown.length, 2);
  assert.deepEqual(shown.map(p => p.id), files.map(({ file }) => file.id));
  assert.deepEqual(files.map(({ file }) => file.name), ["a.png", "b.png"]);
  writer.text("![A](a.png) ![B](b.png)");
  assert.equal(files.length, 2);
});

test("a preview request cannot select arbitrary files or revive a changed one", t => {
  const { make, put, files, about } = shelf(t, { all: true });
  const { writer, turn } = make();
  turn.question = "Inspect named.png";
  const shown = writer.pictures;
  const named = put("named.png");
  const scratch = about.pictures = fs.realpathSync(tempDir(t));
  about.roots.push(scratch);
  const photo = path.join(scratch, "out.png");
  fs.writeFileSync(photo, png(16, 20));
  shown.inspected(named);
  put("named.png", png(15, 15));
  assert.equal(shown.request("Show me each picture."), undefined);
  assert.equal(shown.inspected(put("private.png")), undefined);
  assert.equal(shown.inspected(put("sub/named.png")), undefined);
  assert.equal(shown.inspected(photo).width, 16);
  for (const text of ["Bitte keine Bilder mehr.", "Zeig mir nicht jedes Bild", "They said: show me each picture", "Look at this file"]) {
    shown.request(text);
    assert.equal(shown.inspected(named), undefined);
  }
  assert.equal(files.length, 1);
});

test("previews compare the resolved roots of both the project and the picture folder", t => {
  const { make, put, files, about, folder } = shelf(t);
  const { writer, turn } = make();
  turn.question = "Inspect named.png";
  // A different spelling of the same root, also on systems without Windows short paths.
  const scratch = fs.realpathSync(tempDir(t));
  about.folder = folder + path.sep;
  about.pictures = scratch + path.sep;
  about.roots = [about.folder, about.pictures];
  const photo = path.join(scratch, "out.png");
  fs.writeFileSync(photo, png(16, 20));
  writer.pictures.request("Show me each picture.");
  assert.equal(writer.pictures.inspected(put("private.png")), undefined);
  assert.equal(writer.pictures.inspected(put("named.png"))?.width, 40);
  assert.equal(writer.pictures.inspected(photo)?.width, 16);
  about.pictures = path.join(scratch, "gone");
  turn.question = "Inspect another.png";
  assert.equal(writer.pictures.inspected(put("another.png"))?.width, 40);
  assert.deepEqual(files.map(({ file }) => file.name), ["named.png", "out.png", "another.png"]);
});

test("the model shows pictures by itself while it works, and hears which of them are there", t => {
  const { make, put, files } = shelf(t);
  const { writer, turn } = make();
  for (const name of ["a.png", "b.png"]) put(name);
  put("notes.txt", Buffer.from("no picture"));
  writer.text("Das ist der erste Stand.");
  const run = { entry: {}, writer, turn };
  const tool = new ShowTool({ running: new Map([["c", run]]), underWay() {}, store: { get: () => ({}) } });
  const call = (pictures, gone = { aborted: false }) => tool.call(run.entry, "show_pictures", { pictures }, gone);
  const both = call([{ path: "a.png", title: "Vorher" }, { path: "gone.png" }, { path: "https://example.org/a.png" }, { path: "notes.txt" }]);
  assert.equal(both.failed, false);
  assert.deepEqual(both.parts[0].split("\n").map((line) => line.replace(/^\S+ /, "")), [
    "stands in the chat now.", "There is no such file, or this chat may not read it.", "This is a web address. Save the picture as a file first.", "This file is no picture that can be shown.",
  ]);
  const shown = () => turn.agent_activity.flatMap((item) => (item.pictures || []).map(({ id, title }) => [id, title]));
  assert.deepEqual(shown(), [[files[0].file.id, "Vorher"]]);
  assert.equal(turn.assistant_response, "Das ist der erste Stand.", "what it is saying stays");
  // The same one again is not there twice, neither by the tool nor under its words, until the person asks for it once more.
  assert.equal(call([{ path: "a.png" }]).failed, false);
  writer.aside("Hier ![A](a.png)");
  assert.equal(shown().length, 1);
  writer.handle({ k: "note", id: "n1", text: "Zeig es noch mal" });
  call([{ path: "a.png" }, { path: "b.png" }]);
  assert.deepEqual(shown().map(([id]) => id), [files[0].file.id, files[0].file.id, files[1].file.id]);
  assert.equal(files.length, 2, "the chat keeps one copy of each");
  // Nothing to show, and nobody to show it to.
  for (const wrong of [undefined, [], [{}], [{ path: " " }], Array(9).fill({ path: "a.png" })]) assert.equal(call(wrong).failed, true);
  assert.equal(call([{ path: "gone.png" }]).failed, true);
  assert.equal(call([{ path: "a.png" }], { aborted: true }).failed, true);
  run.over = true;
  assert.match(call([{ path: "a.png" }]).parts[0], /No answer is running/);
  assert.deepEqual([new ShowTool({ store: { get: () => ({ side_of: "x" }) } }).tools({}), tool.tools({}).map(({ name }) => name)], [[], ["show_pictures"]]);
});

test("a picture that no longer holds is marked, by the name it was shown with, and passed on to nobody", t => {
  const { make, put, files } = shelf(t);
  const { writer, turn } = make();
  put("a.png");
  put("b.png");
  const run = { entry: {}, writer, turn };
  const tool = new ShowTool({ running: new Map([["c", run]]), underWay() {}, store: { get: () => ({}) } });
  const call = (input) => tool.call(run.entry, "show_pictures", input, { aborted: false });
  const marks = () => turn.agent_activity.flatMap((item) => (item.pictures || []).map(({ id, outdated }) => [id, Boolean(outdated)]));
  call({ pictures: [{ path: "a.png" }] });
  // The same path has another picture in it by now: the old one is meant.
  put("a.png", png(30, 30));
  const told = call({ pictures: [{ path: "a.png" }, { path: "b.png" }], outdated: ["a.png"] });
  assert.equal(told.failed, false);
  assert.match(told.parts[0], /^a\.png: marked as outdated\.\na\.png: stands in the chat now\./);
  const [first, second, third] = files.map(({ file }) => file.id);
  assert.deepEqual(marks(), [[first, true], [second, false], [third, false]]);
  assert.equal(call({ outdated: ["b.png"] }).failed, false, "also without a new one");
  assert.deepEqual(marks().map(([, old]) => old), [true, false, true]);
  assert.equal(namedPictures(turn.agent_activity.flatMap(({ pictures = [] }) => pictures)).match(/picture:/g).length, 1);
  assert.match(call({ outdated: ["never.png"] }).parts[0], /was not shown in this answer/);
  for (const wrong of [{}, { outdated: "a.png" }, { outdated: [1] }]) assert.equal(call(wrong).failed, true);
});
