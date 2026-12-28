/** The folder of a chat gets the chat's title as its name (connect/folder_name.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { renamedNote } from "../../connect/folder_name.mjs";
import { RealClaude } from "../../connect/providers/index.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

const said = (answer) => JSON.parse(answer.text);
const last = ({ frames }) => frames.at(-1).data;

/** A chat whose folder was made while its first message was written, with an answer that wrote plan.md. */
async function begun(t, { on = computer, ...options } = {}) {
  const setup = await on(t, options);
  const { server, app } = setup;
  const { chat_id: chat } = said(await server.ask("POST", "/chats/warm", { model_id: "plan:claude:opus" }));
  await until(() => app.runs.ready.has(chat));
  const now = () => app.store.get(chat);
  const { turn } = last(await server.ask("POST", "/agent", question(chat, 'run {"plan.md": "Colosseum"}')));
  app.store.save({ ...now(), title: "Trip to Rome: 3 days / 2 nights", title_source: "generated" });
  const from = now().folder;
  /** Its program ends and is gone. */
  const idle = async () => { app.runs.closeWarm(); await until(() => !app.runs.leaving.size); };
  return { ...setup, chat, turn, now, from, idle, to: path.join(path.dirname(from), `Trip to Rome 3 days 2 nights${from.slice(-9)}`) };
}

test("the folder gets the title once nothing of the chat is open, and the chat goes on in it", async (t) => {
  const { app, server, drivers, chat, now, from, to, idle } = await begun(t);
  assert.match(path.basename(from), /^Chat \d{4}-\d\d-\d\d-[0-9a-f]{8}$/);
  const { id: session } = now().sessions.claude;
  app.names.all();
  assert.equal(now().folder, from, "its program still works in there");

  await idle();
  app.names.all();
  assert.deepEqual([now().folder, fs.existsSync(from), fs.readFileSync(path.join(to, "plan.md"), "utf8"), now().naming], [to, false, "Colosseum", undefined]);

  await server.ask("POST", "/agent", question(chat, "and now?"));
  const asked = drivers.claude.log.at(-1);
  assert.deepEqual([asked.workspace, asked.session], [to, session], "the same session, in the folder under its new name");
  assert.ok(asked.text.includes(path.basename(from)) && asked.text.includes(path.basename(to)));
  assert.ok(!asked.text.includes("earlier_in_this_chat"));
  await server.ask("POST", "/agent", question(chat, "and then?"));
  assert.ok(!drivers.claude.log.at(-1).text.includes("renamed"), "it is told once");

  await idle();
  app.store.save({ ...now(), title: "Something else" });
  app.names.all();
  assert.equal(now().folder, to, "a name it has once stays");
});

test("a file an answer named by its full path still opens in the renamed folder", async (t) => {
  const { app, server, browser, chat, now, from, to, idle } = await begun(t, { on: granted });
  const ask = async (said) => { const { json } = await browser.send(server, `POST /agent/chats/${chat}/file`, { path: said }); return json.code || json.text; };
  assert.equal(await ask(`${from}/plan.md:1`), "Colosseum");
  await idle();
  app.names.all();
  assert.equal(now().folder, to);
  assert.deepEqual([await ask(`${from}/plan.md:1`), await ask(`${to}/plan.md`), await ask("plan.md")], ["Colosseum", "Colosseum", "Colosseum"]);
  assert.deepEqual([await ask(`${from}/../plan.md`), await ask(`${from}-other/plan.md`)], ["file_gone", "file_gone"]);
});

test("a folder with a Python environment keeps its name: its programs know the path it was made at", async (t) => {
  for (const at of ["venv", "shop/.venv"]) {
    const { app, now, from, to, idle } = await begun(t);
    fs.mkdirSync(path.join(from, at), { recursive: true });
    fs.writeFileSync(path.join(from, at, "pyvenv.cfg"), "home = /usr/bin");
    await idle();
    app.names.all();
    assert.deepEqual([now().folder, fs.existsSync(to), now().naming], [from, false, undefined], at);
  }
});

test("what an answer did can be taken back in the renamed folder", async (t) => {
  const { app, server, browser, chat, turn, now, to, idle } = await begun(t, { on: granted });
  await idle();
  app.names.all();
  assert.equal(now().folder, to);
  const { files } = said(await browser.send(server, `POST /agent/chats/${chat}/turns/${turn.id}/undo`, { back: true }));
  assert.deepEqual([files.map(({ path: name, back, why }) => [name, back, why]), fs.existsSync(path.join(to, "plan.md"))], [[["plan.md", true, undefined]], false]);
});

test("cut off in the middle, the next start finishes it before anybody asks", async (t) => {
  for (const moved of [false, true]) {
    const { app, server, drivers, home, chat, now, from, to, idle } = await begun(t);
    await idle();
    app.store.save({ ...now(), naming: to });
    if (moved) fs.renameSync(from, to);
    await app.stop();
    const next = await computer(t, { server, home });
    assert.deepEqual([next.app.store.get(chat).folder, next.app.store.get(chat).naming, fs.existsSync(from)], [to, undefined, false], `moved: ${moved}`);
    await server.ask("POST", "/agent", question(chat, "go on"));
    assert.equal(next.drivers.claude.log.at(-1).workspace, to);
    assert.equal(drivers.claude.log.length, 1);
  }
});

test("a folder stays as it is called while a project runs in it, and an ended one can begin again", async (t) => {
  const { app, chat, now, from, to, idle } = await begun(t);
  await idle();
  const entry = { id: "p1", chat, folder: from, state: "up", command: "x", title: "Shop" };
  app.running.entries.set(entry.id, entry);
  app.names.all();
  assert.equal(now().folder, from);
  entry.state = "ended";
  app.names.all();
  assert.deepEqual([now().folder, entry.folder], [to, to]);
  app.running.entries.delete(entry.id);
});

test("nothing that lies there already is touched, nor a folder that is another one by now", async (t) => {
  const { app, now, from, to, idle } = await begun(t);
  await idle();
  fs.mkdirSync(to);
  app.names.all();
  assert.deepEqual([now().folder, now().naming, fs.readdirSync(to)], [from, undefined, []]);
  fs.rmdirSync(to);
  fs.renameSync(from, `${from}-mine`);
  fs.mkdirSync(from);
  app.names.all();
  assert.deepEqual([now().folder, fs.existsSync(to), fs.existsSync(from)], [from, false, true]);
});

test("a chat that began with its title keeps its folder, and so does one without an answer", async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server, { title: "Chat 2026-12-27" });
  const { chat_id: spare } = said(await server.ask("POST", "/chats/warm", { model_id: "plan:claude:opus" }));
  await until(() => app.runs.ready.has(spare));
  app.runs.closeWarm();
  await until(() => !app.runs.leaving.size);
  const before = app.store.get(spare).folder;
  app.names.all();
  assert.deepEqual([app.store.get(chat).folder, app.store.get(spare).folder], ["", before]);
});

test("what Claude Code wrote under the first name goes with the chat", (t) => {
  const home = tempDir(t), id = "0f0e0d0c-0000-4000-8000-000000000001";
  const from = "/u/consens/Chat 2026-12-27-0a1b2c3d", to = "/u/consens/Trip-0a1b2c3d";
  const dir = path.join(home, ".claude", "projects", from.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), "{}");
  RealClaude.prototype.forget.call(Object.create(RealClaude.prototype), to, [{ provider: "claude", id, origin: from }], home);
  assert.equal(fs.existsSync(dir), false);
});

test("the note about it is for whoever was there before", () => {
  const renamed = { from: "Chat 2026-12-27-0a1b2c3d", to: "Trip-0a1b2c3d", after: 2 };
  assert.match(renamedNote({ renamed }, { seen: 2 }), /renamed/);
  assert.deepEqual([renamedNote({ renamed }, { seen: 3 }), renamedNote({}, { seen: 1 })], ["", ""]);
});
