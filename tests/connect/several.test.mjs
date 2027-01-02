/** One question to several models: each answers in a folder of its own, and the chat goes on with the answer the person takes. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { identityOf, sameFolder } from "../../connect/identity.mjs";
import { ChatTools } from "../../connect/chats_tool.mjs";
import { createWorkspace } from "../../connect/workspace.mjs";
import { computer, frames, newChat, question, tempDir, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus", SONNET = "plan:claude:sonnet", GPT = "plan:chatgpt:gpt-test";
const all = (...ids) => ({ models: ids.map((model_id) => ({ model_id, reasoning_effort: "default" })) });
const last = (result) => result.frames.at(-1);
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const answersOf = (turn) => turn.agent_activity.find((item) => item.name === "ask_several").helpers;
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.name === "ask_several")?.data.helpers || [];
const pick = (server, chat, turn, answer) => server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer });
const folderOf = (app, id) => app.store.get(id).folder;

test("everyone knows the conversation, answers in a folder of its own and is one task together", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "file please"));
  const page = server.request("GET", "/tasks");
  const { data } = last(await server.ask("POST", "/agent", question(chat, "Which one? file", all(OPUS, SONNET, GPT))));
  assert.equal(data.turn.status, "completed");
  assert.equal(data.turn.assistant_response, ["Claude Opus", "Claude Sonnet", "GPT Test"].map((label) => `## ${label}\n\nHello from the fake plan.`).join("\n\n"));
  for (const { at } of data.turn.agent_settings.several) assert.equal(data.turn.assistant_response.slice(...at), "Hello from the fake plan.");
  assert.deepEqual(data.turn.agent_settings.several.map(({ label }) => label), ["Claude Opus", "Claude Sonnet", "GPT Test"]);
  const answers = answersOf(data.turn);
  assert.deepEqual(answers.map(({ state, label, gist }) => [state, label, gist]), ["Claude Opus", "Claude Sonnet", "GPT Test"].map((label) => ["done", label, "Hello from the fake plan."]));

  const folders = [chat, ...answers.map(({ id }) => id)].map((id) => folderOf(app, id));
  assert.equal(new Set(folders).size, 4);
  for (const folder of folders) assert.ok(fs.existsSync(path.join(folder, "ergebnis.csv")), "what was there before is there for everyone");
  const asked = [...drivers.claude.log.slice(1), ...drivers.chatgpt.log];
  assert.equal(asked.length, 3);
  for (const { text, tools, instructions } of asked) {
    assert.match(text, /^<earlier_in_this_chat>\nPerson: file please\n\nAnswer \(Claude Opus\): Hello from the fake plan\.\n<\/earlier_in_this_chat>\n\nWhich one\? file$/);
    assert.equal(tools, null);
    assert.match(instructions, /You answer a person/);
  }
  const seen = () => frames(page.text()).flatMap((frame) => frame.data.tasks || []);
  // The first question ended "done" as well, by itself.
  await until(() => seen().at(-1)?.state === "done" && seen().at(-1).helpers);
  const tasks = seen();
  assert.deepEqual([...new Set(tasks.map(({ id }) => id))], [chat]);
  assert.deepEqual([tasks.at(-1).state, tasks.at(-1).helpers, tasks.at(-1).gist], ["done", { done: 3, total: 3 }, "Hello from the fake plan."]);
  assert.equal((await server.ask("GET", "/bookmarks")).json.bookmarks.length, 1);
});

test("while all of them wait for room the task waits, and runs with the first that begins", async (t) => {
  const { server, app } = await computer(t, { slots: 2 });
  const page = server.request("GET", "/tasks");
  const busy = [];
  for (const words of ["slow one", "slow two"]) {
    const chat = await newChat(server);
    busy.push(server.ask("POST", "/agent", question(chat, words)));
    await until(() => app.runs.running.get(chat)?.queued === false);
  }
  const chat = await newChat(server);
  const asked = server.ask("POST", "/agent", question(chat, "slow three", all(OPUS, GPT)));
  const seen = () => frames(page.text()).flatMap((frame) => frame.data.tasks || []).filter(({ id }) => id === chat).map(({ state }) => state);
  await Promise.all([asked, ...busy]);
  await until(() => seen().at(-1) === "done");
  assert.deepEqual(seen().filter((state, i, every) => state !== every[i - 1]), ["queued", "running", "done"]);
});

test("the chat goes on with the answer that was taken: its text, files, folder and record", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const { data } = last(await server.ask("POST", "/agent", question(chat, "file", all(OPUS, GPT))));
  const [first, second] = answersOf(data.turn);
  const before = [chat, second.id].map((id) => folderOf(app, id));
  const taken = await pick(server, chat, data.turn, second.id);
  assert.equal(taken.status, 200);
  const { turn } = taken.json;
  assert.deepEqual([turn.assistant_response, turn.agent_settings.label, turn.agent_settings.picked, turn.agent_settings.several.length], ["Hello from the fake plan.", "GPT Test", second.id, 2]);
  assert.ok(turn.agent_activity.some((item) => item.name === "vm_share_file"));
  assert.deepEqual([chat, second.id].map((id) => folderOf(app, id)), before.reverse());
  assert.ok(sameFolder(app.store.get(chat).folder_at, identityOf(folderOf(app, chat))), "and which one it is goes along");
  assert.equal(app.store.get(second.id).folder_at, "");
  const { files } = (await server.ask("GET", `/files/${chat}`)).json;
  assert.deepEqual(files.map(({ name, turn_id: at }) => [name, at]), [["ergebnis.csv", turn.id]]);
  assert.equal((await server.ask("GET", `/files/${chat}/${files[0].id}`)).text, "a,b\n1,2\n");
  // The same click again, and another one after it.
  assert.equal((await pick(server, chat, data.turn, second.id)).status, 200);
  assert.equal((await pick(server, chat, data.turn, first.id)).json.code, "answer_unavailable");

  await server.ask("POST", "/agent", question(chat, "and now?", { model_id: GPT }));
  assert.deepEqual([drivers.chatgpt.log[1].text, drivers.chatgpt.log[1].session], ["and now?", drivers.chatgpt.log[0].id]);
  assert.equal((await turnsOf(server, first.id))[0].assistant_response, "Hello from the fake plan.");
});

test("whoever is asked next goes on from its own answer, anyone else hears all of them", async (t) => {
  const { server, drivers } = await computer(t);
  const own = await newChat(server);
  await server.ask("POST", "/agent", question(own, "which", all(OPUS, GPT)));
  await server.ask("POST", "/agent", question(own, "more", { model_id: GPT }));
  assert.equal(drivers.chatgpt.log.at(-1).text, "more");
  assert.equal((await turnsOf(server, own))[0].agent_settings.label, "GPT Test");

  const other = await newChat(server);
  await server.ask("POST", "/agent", question(other, "which", all(OPUS, GPT)));
  await server.ask("POST", "/agent", question(other, "more", { model_id: SONNET }));
  assert.match(drivers.claude.log.at(-1).text, /Answer \(Claude Opus, GPT Test, side by side\): ## Claude Opus\n\nHello from the fake plan\.\n\n## GPT Test\n\nHello/);
  assert.equal((await turnsOf(server, other))[0].agent_settings.picked, undefined);
});

test("taking a finished answer ends the others, a Stop keeps what is finished", async (t) => {
  const { server, app } = await computer(t, { pace: 20 });
  const chat = await newChat(server);
  app.runs.drivers.chatgpt.pace = 5;
  const answer = server.request("POST", "/agent", question(chat, "slow", all(OPUS, GPT)));
  const quick = await until(() => live(answer).find(({ state }) => state === "done"), 8000);
  const [turnId] = app.store.get(chat).turns;
  const taken = await pick(server, chat, { id: turnId }, quick.id);
  assert.equal(taken.json.turn.agent_settings.label, "GPT Test");
  assert.deepEqual(answersOf(taken.json.turn).map(({ state, code }) => [state, code]), [["failed", "cancelled"], ["done", ""]]);
  assert.equal(app.runs.running.size, 0);
  assert.equal(last(await answer.finish()).type, "final");
});

test("what the person writes meanwhile reaches everyone, and nobody answering is a failure", async (t) => {
  const { server, app } = await computer(t, { pace: 10 });
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow", all(OPUS, GPT)));
  await until(() => live(answer).filter(({ state }) => state === "running").length === 2);
  const { request } = app.runs.running.get(chat);
  await until(() => [...app.runs.running.values()].filter((run) => run.parent?.run.chat === chat && run.turn.assistant_response).length === 2);
  const note = { text: "shorter", note_id: "0123456789ab" };
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${request}/notes`, note)).json.status, "added");
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${request}/notes`, note)).json.status, "added");
  const { data } = last(await answer.finish());
  assert.equal(data.turn.agent_activity.filter((item) => item.from_user).length, 1);
  for (const { id } of answersOf(data.turn)) assert.match((await turnsOf(server, id))[0].assistant_response, /^[^[]*\[shorter\][^[]*$/);

  const none = await newChat(server);
  const end = last(await server.ask("POST", "/agent", question(none, "limit", all(OPUS, GPT))));
  assert.deepEqual([end.type, end.data.code], ["error", "limit_reached"]);
});

test("only what an answer has read counts as read, for the turn and for the one that is taken", async (t) => {
  const { server, app } = await computer(t, { pace: 10 });
  const notes = (chat, body) => server.ask("POST", `/agent/chats/${chat}/requests/${app.runs.running.get(chat).request}/notes`, body);
  const note = { text: "shorter", note_id: "0123456789ab" };
  const asked = async (words) => {
    const chat = await newChat(server);
    const answer = server.request("POST", "/agent", question(chat, words, all(OPUS, GPT)));
    await until(() => [...app.runs.running.values()].filter((run) => run.parent?.run.chat === chat && run.turn.assistant_response).length === 2);
    // Whoever is the second one here reads nothing of it.
    if (words === "slow") [...app.runs.running.values()].find((run) => run.parent?.run.chat === chat && run.provider === "chatgpt").session.notes = Object.assign([], { push: () => 0 });
    assert.equal((await notes(chat, note)).json.status, "added");
    assert.equal((await notes(chat, { ...note, text: "longer" })).status, 409, "another message is not the same one again");
    return { chat, turn: last(await answer.finish()).data.turn };
  };
  const nobody = await asked("slow deaf");
  assert.deepEqual([nobody.turn.unread_notes, nobody.turn.agent_activity.some((item) => item.from_user)], [[{ id: note.note_id, text: "shorter" }], false]);

  const { chat, turn } = await asked("slow");
  assert.deepEqual([turn.unread_notes, turn.agent_activity.filter((item) => item.from_user).length], [undefined, 1]);
  const { id } = answersOf(turn).find(({ label }) => label === "GPT Test");
  const { json } = await pick(server, chat, turn, id);
  assert.deepEqual([json.turn.unread_notes, json.turn.agent_activity.some((item) => item.from_user)], [[{ id: note.note_id, text: "shorter" }], false]);

  const other = await asked("slow");
  const read = await pick(server, other.chat, other.turn, answersOf(other.turn).find(({ label }) => label === "Claude Opus").id);
  assert.deepEqual([read.json.turn.unread_notes, read.json.turn.agent_activity.filter((item) => item.from_user).length], [undefined, 1]);
});

test("a provider that takes a message only after an answer was taken changes nothing of that any more", async (t) => {
  const { server, app } = await computer(t, { pace: 20 });
  app.runs.drivers.claude.pace = 1;
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow", all(OPUS, GPT)));
  const done = await until(() => live(answer).find(({ state }) => state === "done"));
  const { request } = app.runs.running.get(chat);
  const { session } = [...app.runs.running.values()].find((run) => run.parent?.run.chat === chat);
  let take;
  session.note = () => new Promise((resolve) => { take = resolve; });
  const said = server.request("POST", `/agent/chats/${chat}/requests/${request}/notes`, { text: "shorter", note_id: "0123456789ab" });
  await until(() => take);
  const [id] = app.store.get(chat).turns;
  assert.equal((await pick(server, chat, { id }, done.id)).json.turn.agent_settings.picked, done.id);
  take(true);
  await said.finish();
  const [turn] = await turnsOf(server, chat);
  assert.equal(turn.agent_settings.picked, done.id);
  assert.deepEqual(turn.unread_notes, [{ id: "0123456789ab", text: "shorter" }]);
});

test("files the person attached are there for everyone, and a deleted chat takes its answers along", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=note.txt`, Buffer.from("hello"), { type: "application/octet-stream" });
  const { data } = last(await server.ask("POST", "/agent", question(chat, "read", { ...all(OPUS, GPT), file_ids: [file] })));
  const ids = answersOf(data.turn).map(({ id }) => id);
  for (const id of ids) assert.equal(fs.readdirSync(folderOf(app, id)).filter((name) => name.startsWith("note-")).length, 1);
  await server.ask("DELETE", `/chats/${chat}`);
  for (const id of ids) assert.equal(app.store.get(id), null);
});

test("a power cut leaves the finished answers to be taken", async (t) => {
  const one = await computer(t, { pace: 20 });
  one.app.runs.drivers.chatgpt.pace = 1;
  const chat = await newChat(one.server);
  const answer = one.server.request("POST", "/agent", question(chat, "slow", all(OPUS, GPT)));
  await until(() => live(answer).some(({ state }) => state === "done"));
  await one.app.stop();
  const next = await computer(t, { server: one.server, home: one.home });
  const [turn] = await turnsOf(next.server, chat);
  assert.equal(turn.status, "completed");
  const [cut, done] = answersOf(turn);
  assert.deepEqual([cut.code, done.state], ["interrupted", "done"]);
  assert.equal((await pick(next.server, chat, turn, cut.id)).json.code, "answer_unavailable");
  assert.equal((await pick(next.server, chat, turn, done.id)).json.turn.agent_settings.label, "GPT Test");
});

test("only a few, each of them once and one that is there", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const ask = async (more) => (await server.ask("POST", "/agent", question(chat, "hi", more))).status;
  assert.equal(await ask(all(OPUS, OPUS)), 422);
  assert.equal(await ask({ models: [] }), 422);
  assert.equal(await ask(all(OPUS, SONNET, GPT, "plan:claude:a", "plan:claude:b")), 422);
  assert.equal(await ask(all(OPUS, "deepseek")), 422);
  assert.equal(await ask({ models: [null, null] }), 422);
  assert.equal(await ask(all(GPT)), 200, "one in the list is an ordinary question");
});

test("a pick that broke off half way is finished, one the disk refused never happened", async (t) => {
  const one = await computer(t);
  const { server, app } = one;
  const chat = await newChat(server);
  const { data } = last(await server.ask("POST", "/agent", question(chat, "file", all(OPUS, GPT))));
  const [first, second] = answersOf(data.turn);
  const folders = [chat, second.id].map((id) => folderOf(app, id));
  const write = app.store.write.bind(app.store);

  app.store.write = (file, value) => {
    if (value.agent_settings?.picked) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    write(file, value);
  };
  assert.equal((await pick(server, chat, data.turn, first.id)).json.code, "disk_full");
  assert.deepEqual((await server.ask("GET", `/files/${chat}`)).json.files, []);
  assert.equal(app.store.get(chat).picking, undefined);

  // The power goes when the turn is written down and the chat is not yet.
  let gone = false;
  app.store.write = (file, value) => {
    if (gone) throw new Error("no power");
    write(file, value);
    gone ||= Boolean(value.agent_settings?.picked);
  };
  await pick(server, chat, data.turn, second.id);
  await app.stop();
  const next = await computer(t, { server, home: one.home });
  assert.deepEqual([chat, second.id].map((id) => folderOf(next.app, id)), [...folders].reverse());
  const [turn] = await turnsOf(server, chat);
  assert.equal(turn.agent_settings.picked, second.id);
  await server.ask("POST", "/agent", question(chat, "and now?", { model_id: GPT }));
  assert.equal(next.drivers.chatgpt.log.at(-1).text, "and now?", "its own record goes on");
  assert.equal(next.app.store.get(chat).picking, undefined);
});

for (const status of ["completed", "failed"]) {
  test(`a dispatched comparison survives a power cut between the final turn and chat writes (${status})`, async t => {
    const { app, server, home, drivers } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hi"));
    const file = "cd".repeat(16);
    await server.ask("PUT", `/files/${chat}/${file}?name=note.txt`, Buffer.from("contents"), { type: "application/octet-stream" });
    const chatFile = app.store.path(chat, "chat.json");
    const write = app.store.write.bind(app.store);
    let running;
    t.mock.method(app.store, "write", (at, value) => {
      if (at === chatFile && value.running === 2) running = JSON.stringify(value);
      write(at, value);
    });
    const text = status === "completed" ? "compared question" : "compared question signedout";
    await server.ask("POST", "/agent", question(chat, text, { ...all(OPUS, GPT), file_ids: [file] }));
    await until(() => app.runs.idle);
    assert.deepEqual([drivers.claude.log.length, drivers.chatgpt.log.length], [2, 1]);
    await app.stop();
    // The turn made it to disk, but chat.json still describes a running answer.
    fs.writeFileSync(chatFile, running);
    const next = await computer(t, { home });
    assert.equal(next.app.store.turn(chat, 2).status, status);
    await next.server.ask("POST", "/agent", question(chat, "next", { model_id: SONNET }));
    const [asked] = next.drivers.claude.log;
    assert.match(asked.text, /compared question/);
    if (status === "completed") assert.match(asked.text, /## GPT Test/);
    assert.deepEqual(asked.attachments.map(({ source }) => fs.readFileSync(source, "utf8")), ["contents"]);
  });
}

for (const stage of ["start", "copy", "queue", "one sent"]) {
  for (const ending of ["stop", "power cut"]) {
    test(`a comparison belongs in later prompts only after the first dispatch (${stage}, ${ending})`, async t => {
      const one = await computer(t);
      const { app, server, drivers, home } = one;
      const chat = await newChat(server);
      const file = "cd".repeat(16);
      await server.ask("PUT", `/files/${chat}/${file}?name=private.txt`, Buffer.from("secret"), { type: "application/octet-stream" });
      const wait = Promise.withResolvers();
      t.after(wait.resolve);
      const reached = Promise.withResolvers();
      const hold = async () => { reached.resolve(); await wait.promise; return ""; };
      const sent = stage === "one sent";
      if (stage === "start") t.mock.method(app.runs, "parted", hold);
      if (stage === "copy") t.mock.method(app.runs.several, "copy", hold);
      if (stage === "queue") t.mock.method(app.runs.slots, "takes", () => { reached.resolve(); return false; });
      if (sent) {
        drivers.chatgpt.before = () => wait.promise;
        const open = drivers.claude.open.bind(drivers.claude);
        t.mock.method(drivers.claude, "open", async options => {
          const session = await open(options);
          session.ask = async (text, emit, { begin }) => {
            const refused = await begin();
            if (refused) return refused;
            await hold();
            return { k: "failed", code: "cancelled" };
          };
          return session;
        });
      }
      const body = question(chat, "private question", { ...all(OPUS, GPT), file_ids: [file] });
      const pending = server.ask("POST", "/agent", body);
      await reached.promise;
      // Preserve exactly what recovery would find, before the orderly stop writes its result.
      const kept = path.join(home, "kept");
      if (ending === "power cut") fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
      assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {})).status, 200);
      wait.resolve();
      await pending;
      await until(() => app.runs.idle);
      t.mock.restoreAll();
      assert.equal(drivers.chatgpt.log.length, 0);
      let next = one;
      if (ending === "power cut") {
        await app.stop();
        fs.rmSync(path.join(home, "accounts"), { recursive: true });
        fs.renameSync(kept, path.join(home, "accounts"));
        next = await computer(t, { home });
      }
      const [turn] = await turnsOf(next.server, chat);
      assert.equal(turn.question, body.question);
      assert.equal(turn.agent_failure.code, ending === "stop" ? "cancelled" : "interrupted");
      await next.server.ask("POST", "/agent", question(chat, "next", { model_id: GPT }));
      const [{ text, attachments }] = next.drivers.chatgpt.log;
      assert.equal(text.includes("private question"), sent);
      assert.deepEqual(attachments.map(({ source }) => fs.readFileSync(source, "utf8")), sent ? ["secret"] : []);
      assert.equal(Boolean(next.app.store.turn(chat, 1).withheld), !sent);
    });
  }
}

test("a Stop does not wait for the folders", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "file"));
  const { several } = app.runs;
  const { copy } = several;
  let go;
  several.copy = async (...given) => { await new Promise((resolve) => { go = resolve; }); return copy.apply(several, given); };
  const both = server.request("POST", "/agent", question(chat, "which", all(OPUS, GPT)));
  await until(() => go);
  app.runs.stop(chat, app.runs.running.get(chat).request);
  assert.equal(last(await both.finish()).data.code, "cancelled");
  go();
  await until(() => app.store.children(chat).every(({ folder }) => !fs.readdirSync(folder).length));
  assert.equal(drivers.claude.log.length, 1);
});

test("a used-up plan fails alone, the other model answers", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const { several } = app.runs;
  const { copy } = several;
  const open = [];
  several.copy = async (...given) => { await new Promise((resolve) => { open.push(resolve); }); return copy.apply(several, given); };
  const both = server.request("POST", "/agent", question(chat, "which", all(OPUS, GPT)));
  await until(() => open.length === 2);
  await server.ask("POST", "/agent", question(await newChat(server), "limit"));
  const asked = drivers.claude.log.length;
  for (const go of open) go();
  const { data } = last(await both.finish());
  assert.deepEqual(answersOf(data.turn).map(({ state, code, resets_at: at }) => [state, code, Boolean(at)]), [["failed", "limit_reached", true], ["done", "", false]]);
  assert.equal(drivers.claude.log.length, asked);
});

test("a folder that cannot be copied leaves nothing behind", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "file"));
  const real = fs.promises.copyFile;
  t.after(() => { fs.promises.copyFile = real; });
  fs.promises.copyFile = async (from, to, ...rest) => {
    await real(from, to, ...rest);
    throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  };
  const { data } = last(await server.ask("POST", "/agent", question(chat, "which", all(OPUS, GPT))));
  assert.equal(data.code, "disk_full");
  const children = app.store.children(chat);
  assert.equal(children.length, 2);
  for (const { folder } of children) assert.ok(!fs.existsSync(folder));
});

/** Calls `act(folder of the first answer)` once, while the chat's folder is being looked at for the copies. */
function whileCopying(t, app, chat, act) {
  const { readdir } = fs.promises;
  t.after(() => { fs.promises.readdir = readdir; });
  fs.promises.readdir = async (dir, ...more) => {
    const found = await readdir(dir, ...more);
    // Both copies look at it at the same time.
    if (dir === folderOf(app, chat) && fs.promises.readdir !== readdir) { fs.promises.readdir = readdir; act(folderOf(app, app.store.children(chat)[0].id)); }
    return found;
  };
}

test("while the folder is copied nothing is taken from one that came to its place, nor put into one at the place of a copy", async (t) => {
  for (const which of ["source", "target"]) {
    const { server, app, drivers } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "file"));
    app.runs.closeWarm(chat);
    const foreign = fs.realpathSync(tempDir());
    whileCopying(t, app, chat, (copy) => {
      const dir = which === "source" ? folderOf(app, chat) : copy;
      fs.renameSync(dir, `${dir}-old`);
      if (which === "target") fs.symlinkSync(foreign, dir);
      else { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, "ergebnis.csv"), "foreign"); }
    });
    const { data } = last(await server.ask("POST", "/agent", question(chat, "hi", all(OPUS, GPT))));
    assert.deepEqual(answersOf(data.turn || data.saved_answer.turn).map(({ code }) => code), which === "source" ? ["folder_gone", "folder_gone"] : ["folder_gone", ""]);
    assert.deepEqual(fs.readdirSync(foreign), []);
    assert.equal(drivers.claude.log.length, 1, "only the first question");
  }
});

test("a file somebody put into the place of a copy stays there", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "file"));
  let mine;
  whileCopying(t, app, chat, (copy) => { mine = path.join(copy, "ergebnis.csv"); fs.writeFileSync(mine, "mine"); });
  await server.ask("POST", "/agent", question(chat, "hi", all(OPUS, GPT)));
  await app.runs.quiet();
  assert.equal(fs.readFileSync(mine, "utf8"), "mine");
});

test("a folder that came to the place of one that is dropped stays as it is", async (t) => {
  const { app } = await computer(t);
  const { runs } = app, { several, store } = runs;
  const made = createWorkspace(runs.files, "Teil"), which = identityOf(made);
  const chat = store.create({ title: "x" });
  store.save({ ...store.get(chat.id), folder: made });
  fs.renameSync(made, `${made}-moved`);
  fs.mkdirSync(made);
  fs.writeFileSync(path.join(made, "mine.txt"), "mine");
  await several.empty({ helper: { id: chat.id }, made, which });
  assert.equal(fs.readFileSync(path.join(made, "mine.txt"), "utf8"), "mine");
  fs.rmSync(made, { recursive: true });
  fs.renameSync(`${made}-moved`, made);
  await several.empty({ helper: { id: chat.id }, made, which });
  assert.deepEqual(fs.readdirSync(runs.files), []);
});

test("what one that broke off had written can be read, and a page opened later sees who answers", async (t) => {
  const { server, app } = await computer(t, { pace: 20 });
  const chat = await newChat(server);
  app.runs.drivers.chatgpt.pace = 1;
  const answer = server.request("POST", "/agent", question(chat, "slow", all(OPUS, GPT)));
  await until(() => live(answer).some(({ state }) => state === "done"));
  const { running } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.deepEqual(running.agent_settings.several.map(({ model_id }) => model_id), [OPUS, GPT]);
  app.runs.stop(chat, running.client_request_id);
  const { turn } = last(await answer.finish()).data;
  const [cut] = turn.agent_settings.several;
  assert.match(turn.assistant_response.slice(...cut.at), /^Hello 0 1/);
});

test("a file of the question is there for whichever provider is asked next", async (t) => {
  const { server, app, drivers } = await computer(t);
  const file = "cd".repeat(16);
  for (const taken of [true, false]) {
    const chat = await newChat(server);
    await server.ask("PUT", `/files/${chat}/${file}?name=note.txt`, Buffer.from("hello"), { type: "application/octet-stream" });
    const { data } = last(await server.ask("POST", "/agent", question(chat, "read", { ...all(OPUS, SONNET), file_ids: [file] })));
    if (taken) await pick(server, chat, data.turn, answersOf(data.turn)[0].id);
    await server.ask("POST", "/agent", question(chat, "more", { model_id: GPT }));
    const { attachments, workspace } = drivers.chatgpt.log.at(-1);
    assert.equal(attachments.length, 1);
    assert.equal(workspace, folderOf(app, chat));
    assert.ok(fs.existsSync(path.join(workspace, attachments[0].name)));
  }
});

test("rolling back a pick leaves a file that already belonged to the chat untouched", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const { data } = last(await server.ask("POST", "/agent", question(chat, "file", all(OPUS, GPT))));
  const [first] = answersOf(data.turn);
  const [file] = app.store.files(first.id);
  const url = `/files/${chat}/${file.id}?name=original.txt`;
  assert.equal((await server.ask("PUT", url, Buffer.from("original"))).status, 200);
  assert.notEqual((await pick(server, chat, data.turn, first.id)).status, 200);
  assert.equal(app.store.file(chat, file.id).name, "original.txt");
  assert.equal(app.store.bytes(chat, file.id).toString(), "original");
  assert.equal(app.store.get(chat).picking, undefined);
});

test("version evidence: side by side the heading and saved column follow the answer", async t => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = (text, emit, more) => {
      emit({ k: "model", model: "claude-opus-5-7" });
      return ask(text, emit, more);
    };
    return session;
  };
  const { data: { turn } } = last(await server.ask("POST", "/agent", question(chat, "Which?", all(OPUS, GPT))));
  const [answer] = answersOf(turn);
  assert.deepEqual([answer.label, answer.title], ["Claude Opus 5.7", "Claude Opus 5.7"]);
  assert.equal(app.store.turn(answer.id, 1).agent_settings.label, "Claude Opus 5.7");
  assert.match(turn.assistant_response, /^## Claude Opus 5\.7\n/);
  assert.equal(turn.agent_settings.several[0].label, "Claude Opus 5.7");
  const tools = new ChatTools(app.runs);
  const saved = app.store.turn(chat, 1);
  assert.match(tools.told(saved, 1), /Answer \(Claude Opus 5\.7, GPT Test/);
  assert.match(tools.about(app.store.get(chat)), /Claude Opus 5\.7, GPT Test/);
  assert.equal(app.store.get(chat).model_label, "Claude Opus 5.7, GPT Test");
  delete saved.agent_settings.several[0].answered_model;
  assert.doesNotMatch(tools.told(saved, 1), /Opus 5\.7/);
  assert.equal(turn.assistant_response.slice(...turn.agent_settings.several[0].at), "Hello from the fake plan.");
});
