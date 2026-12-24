/** Pictures made by the image model of consens: allowed for one answer, fetched beside the line, kept only here. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { publicTurn } from "../../connect/frames.mjs";
import { pictureName } from "../../connect/pictures.mjs";
import { reviewMaterial } from "../../connect/review.mjs";
import { FakeServer, PICTURE, Painter, computer, frames, newChat, question, until } from "./helpers.mjs";
import { callTool } from "./fake_driver.mjs";

const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
const filesOf = async (server, chat) => (await server.ask("GET", `/files/${chat}`)).json.files;
const paint = (...calls) => `use ${JSON.stringify(calls.map((input) => ["create_image", typeof input === "string" ? { description: input } : input]))}`;
const steps = (exchange) => frames(exchange.text()).filter(({ type, data }) => type === "activity" && data.name === "create_image").map(({ data }) => data);

async function setup(t, { greeting = { consens_helpers: true, consens_images: true }, ...options } = {}) {
  const server = await FakeServer.open(t, { greeting });
  const painter = new Painter(server);
  const made = await computer(t, { server, ...options });
  made.app.pictures.again = 5;
  const ask = async (text, more = {}) => {
    const chat = more.chat || await newChat(server, more.temporary ? { temporary: true } : {});
    const { chat: _chat, temporary: _temporary, ...fields } = more;
    const body = question(chat, text, { consens_images: true, ...fields });
    return { chat, body, answer: server.request("POST", "/agent", body) };
  };
  return { ...made, painter, ask };
}
let photos = 0;
const attach = async (server, chat, name = "strand.png", bytes = Buffer.from("a photo")) => {
  photos += 1;
  return (await server.ask("PUT", `/files/${chat}/${photos.toString(16).padStart(32, "0")}?name=${name}`, bytes, { type: "application/octet-stream" })).json.file;
};

test("a picture is made at consens, stands in the answer and lies only here", async (t) => {
  const { server, app, painter, drivers, ask } = await setup(t);
  assert.equal(server.hellos[0].consens_images, true);
  const { chat, body, answer } = await ask(paint({ description: "Ein Boot auf einem stillen See", shape: "16:9" }));
  const { data } = last(await answer.finish());
  assert.match(data.response, /^The picture is made \(1376 × 768\)\. .* it is "Ein Boot auf einem stillen See\.jpg", id [0-9a-f]{32}\./);
  assert.deepEqual(painter.asked.map(({ id: _id, ...asked }) => asked), [{ run: body.client_request_id, prompt: "Ein Boot auf einem stillen See", shape: "16:9", templates: 0 }]);
  await until(() => painter.forgotten.length);
  assert.equal(painter.open.size, 0, "consens forgets it");
  const [first, sized, end] = steps(answer);
  assert.deepEqual([first.status, first.picture, first.width], ["running", "i1", undefined]);
  assert.deepEqual([sized.status, sized.width, sized.height, sized.id], ["running", 1376, 768, first.id], "its place is known before it is there");
  assert.deepEqual([end.status, end.width, end.outcome], ["succeeded", 1376, undefined]);
  const [file] = await filesOf(server, chat);
  assert.deepEqual([file.kind, file.mime, file.turn_id, file.origin], ["made_image", "image/jpeg", data.turn_id, { source: "made", ref: "i1", caption: "Ein Boot auf einem stillen See" }]);
  assert.deepEqual((await server.ask("GET", `/files/${chat}/${file.id}`)).bytes, PICTURE);
  const { turns: [turn] } = await conversation(server, chat);
  assert.equal(turn.made_images, 1);
  assert.ok(!("named" in turn));
  assert.match(drivers.claude.log[0].text, /\n\n\[Named with @: the person allows `create_image` for this answer\]$/);
  assert.deepEqual(server.said.filter(({ t: kind }) => kind === "helper_over").map(({ run }) => run), [body.client_request_id]);
  assert.deepEqual(reviewMaterial(app.runs.store.turn(chat, 1), []).files, ["picture i1, made for this answer and shown above it"]);
  await until(() => app.runs.idle);
});

test("a photo and an earlier picture are changed by their names", async (t) => {
  const { server, painter, ask } = await setup(t);
  const chat = await newChat(server);
  const photo = await attach(server, chat);
  const { answer } = await ask(paint({ description: "Mach daraus Abend", pictures: ["strand.png"] }), { chat, file_ids: [photo.id] });
  await answer.finish();
  await until(() => painter.forgotten.length === 1);
  const again = await ask(paint({ description: "Und jetzt Nacht", pictures: ["Mach daraus Abend.jpg", photo.id] }), { chat });
  await again.answer.finish();
  assert.deepEqual(painter.asked.map(({ templates }) => templates), [1, 2]);
  const missing = await ask(paint({ description: "x", pictures: ["../device.json"] }), { chat });
  assert.match(last(await missing.answer.finish()).data.response, /REFUSED This chat has no picture "\.\.\/device\.json"\. It has: "Und jetzt Nacht\.jpg", "Mach daraus Abend\.jpg", "strand\.png"/);
  assert.equal(painter.asked.length, 2);
});

test("what goes along are the bytes of the file and nothing around it", async (t) => {
  const { server, painter, ask } = await setup(t);
  const chat = await newChat(server);
  const photo = await attach(server, chat);
  painter.hold = true;
  const { answer } = await ask(paint({ description: "x", pictures: [photo.id] }), { chat });
  const one = await until(() => [...painter.open.values()].find(({ given }) => given.length));
  assert.deepEqual(one.given, [Buffer.from("a photo")]);
  painter.hold = false;
  await answer.finish();
});

test("without @Image in this message nothing leaves the computer", async (t) => {
  const { server, painter, ask } = await setup(t);
  const { chat, answer } = await ask(paint("Ein Boot"), { consens_images: undefined });
  assert.match(last(await answer.finish()).data.response, /REFUSED The person has not allowed pictures for this answer\. .*@Image.*The person sees no picture\./);
  assert.deepEqual(steps(answer), []);
  await (await ask("hi", { chat })).answer.finish();
  assert.match(last(await (await ask(paint("Ein Boot"), { chat, consens_images: undefined })).answer.finish()).data.response, /REFUSED/);
  assert.deepEqual(painter.asked, []);
});

test("a refusal, a full day and a slow provider are told in words, and no file is there", async (t) => {
  const { server, painter, ask } = await setup(t);
  for (const [code, words] of [["refused", /declined to make this picture/], ["allowance_reached", /daily allowance at consens is not enough/], ["timeout", /did not finish in time/], ["something new", /made no picture/]]) {
    painter.code = code;
    const { chat, answer } = await ask(paint("Ein Boot"));
    assert.match(last(await answer.finish()).data.response, words);
    const end = steps(answer).at(-1);
    assert.deepEqual([end.status, end.outcome, end.code], ["failed", "failed", code === "something new" ? "failed" : code]);
    assert.deepEqual(await filesOf(server, chat), []);
    assert.ok(!("made_images" in (await conversation(server, chat)).turns[0]));
  }
});

test("a Stop ends it at consens too", async (t) => {
  const { server, painter, ask } = await setup(t);
  painter.hold = true;
  const { chat, body, answer } = await ask(paint("Ein Boot"));
  await until(() => steps(answer).some(({ width }) => width));
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`);
  await answer.finish();
  await until(() => painter.forgotten.length === 1);
  assert.deepEqual(await filesOf(server, chat), []);
  const item = (await conversation(server, chat)).turns[0].agent_activity.find(({ name }) => name === "create_image");
  assert.notEqual(item.status, "running");
});

test("while consens is away for a moment it is asked again, and a restart there is an end", async (t) => {
  const { server, app, painter, ask } = await setup(t);
  painter.away = 3;
  assert.match(last(await (await ask(paint("Ein Boot"))).answer.finish()).data.response, /^The picture is made/);
  painter.hold = true;
  const { answer } = await ask(paint("Ein Boot"));
  await until(() => steps(answer).some(({ width }) => width));
  painter.open.clear();
  assert.match(last(await answer.finish()).data.response, /REFUSED The connection to consens was cut off/);
  app.pictures.longest = 60;
  assert.match(last(await (await ask(paint("Ein Boot"))).answer.finish()).data.response, /REFUSED The image provider did not finish in time/);
  assert.ok(server.asked.length < 200, "never in a hurry");
});

test("an older server has the tool not shown, and a call is no crash", async (t) => {
  const { app, drivers, painter, ask } = await setup(t, { greeting: { consens_helpers: true } });
  await (await ask("hi")).answer.finish();
  const names = async () => (await callTool(drivers.claude.log.at(-1).tools, "tools/list", {})).message.result.tools.map(({ name }) => name);
  assert.ok(!(await names()).includes("create_image"));
  app.pictures.able = true;
  assert.ok((await names()).includes("create_image"));
  assert.deepEqual(painter.asked, []);
});

test("several calls make several pictures; what is no picture at all is no file", async (t) => {
  const { server, painter, ask } = await setup(t);
  const { chat, answer } = await ask(paint("Ein Boot", "Ein Haus"));
  await answer.finish();
  assert.deepEqual((await filesOf(server, chat)).map(({ origin, name }) => [origin.ref, name]), [["i1", "Ein Boot.jpg"], ["i2", "Ein Haus.jpg"]]);
  assert.equal((await conversation(server, chat)).turns[0].made_images, 2);
  const wrong = await ask(paint({ description: " " }, { description: "x", shape: "5:1" }, { description: "x", pictures: ["a", "b", "c", "d", "e"] }));
  assert.equal(last(await wrong.answer.finish()).data.response.match(/REFUSED/g).length, 3);
  assert.equal(painter.asked.length, 2);
});

test("a full disk is said, a deleted chat and a temporary one leave nothing", async (t) => {
  const { server, app, paths, ask } = await setup(t);
  const { saveFile } = app.store;
  app.store.saveFile = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  const { answer } = await ask(paint("Ein Boot"));
  assert.match(last(await answer.finish()).data.response, /REFUSED The picture could not be saved on this computer/);
  app.store.saveFile = saveFile;
  for (const temporary of [false, true]) {
    const { chat, answer: other } = await ask(paint("Zebraboot"), { temporary });
    await other.finish();
    assert.equal((await filesOf(server, chat)).length, 1);
    await server.ask("DELETE", `/chats/${chat}`);
    const left = fs.readdirSync(paths.home, { recursive: true }).filter((name) => String(name).includes(chat));
    assert.deepEqual(left.filter((name) => fs.statSync(path.join(paths.home, String(name))).isFile()), []);
  }
});

test("a chat that goes on from the answer has its own picture and says so in an export", async (t) => {
  const { server, ask } = await setup(t);
  const { chat, answer } = await ask(paint("Ein Boot"));
  const { data } = last(await answer.finish());
  const { json: { chat_id: next } } = await server.ask("POST", `/agent/chats/${chat}/branch`, { turn_id: data.turn_id });
  await server.ask("DELETE", `/chats/${chat}`);
  const [file] = await filesOf(server, next);
  assert.deepEqual((await server.ask("GET", `/files/${next}/${file.id}`)).bytes, PICTURE);
  assert.equal((await conversation(server, next)).turns[0].made_images, 1);
});

test("its name is the first words of the description", () => {
  assert.equal(pictureName("Ein <b>Boot</b>, ganz: still / auf dem See bei Nacht"), "Ein bBootb ganz still auf dem See.jpg");
  assert.equal(pictureName("???"), "Picture.jpg");
  assert.equal(publicTurn({ assistant_response: "", named: true, made_images: 1 }).made_images, 1);
});
