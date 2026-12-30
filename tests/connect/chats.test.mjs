/** Chats end to end: requests over a line, answers from a fake plan, everything on this computer's disk. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { handedOver, withHistory } from "../../connect/instructions.mjs";
import { attachmentsFor } from "../../connect/providers/chatgpt.mjs";
import { computer, frames, held, newChat, question, sleep, until } from "./helpers.mjs";

const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;

test("a question is answered, saved and listed", async (t) => {
  const { server, app, paths } = await computer(t);
  const chat = await newChat(server, { title: "" });
  assert.equal((await server.ask("GET", "/bookmarks")).json.bookmarks.length, 0, "a chat without a message is no entry");
  const answer = await server.ask("POST", "/agent", question(chat, "think search command file please"));
  assert.equal(answer.status, 200);
  assert.equal(answer.type, "text/event-stream");
  assert.deepEqual([answer.frames[0].type, answer.frames[1].type, last(answer).type], ["accepted", "started", "final"]);
  assert.deepEqual(answer.frames.map((frame) => frame.seq), answer.frames.map((_, index) => index + 1));
  assert.equal(last(answer).data.response, "Hello from the fake plan.");
  const names = last(answer).data.turn.agent_activity.filter((item) => item.kind === "tool").map((item) => item.name);
  assert.deepEqual(names, ["web_search", "vm_exec", "vm_write_file", "vm_share_file"]);

  const { turns, running, has_more: more } = await conversation(server, chat);
  assert.deepEqual([turns.length, running, more], [1, null, false]);
  assert.equal(turns[0].consensus, "Hello from the fake plan.");
  const [entry] = (await server.ask("GET", "/bookmarks")).json.bookmarks;
  assert.deepEqual([entry.id, entry.title, entry.model_label, entry.has_consensus], [chat, "think search command file please", "Claude Opus", true]);

  const { files } = (await server.ask("GET", `/files/${chat}`)).json;
  assert.deepEqual([files[0].name, files[0].turn_id, files[0].kind], ["ergebnis.csv", turns[0].id, "vm_file"]);
  const file = await server.ask("GET", `/files/${chat}/${files[0].id}`);
  assert.deepEqual([file.type, file.text], ["text/csv", "a,b\n1,2\n"]);
  assert.equal(app.providers.states.claude.usage[0].resets_at, "2030-03-17T17:46:40.000Z");
  if (process.platform !== "win32") {
    for (const name of fs.readdirSync(paths.home, { recursive: true })) {
      const stat = fs.statSync(path.join(paths.home, name));
      if (!name.startsWith("files") && !stat.isDirectory()) assert.equal(stat.mode & 0o777, 0o600, name);
    }
    assert.equal(fs.statSync(paths.accounts).mode & 0o777, 0o700);
  }
});

test("the same question never runs twice", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const first = server.request("POST", "/agent", body);
  await until(() => first.text().includes("accepted"));
  const second = await server.ask("POST", "/agent", body);
  assert.deepEqual([second.status, second.json.code, second.json.recovery_state], [409, "request_running", "running"]);
  assert.equal((await server.ask("POST", "/agent", { ...body, recover_only: true })).json.recovery_state, "running");
  await first.finish();
  const again = await server.ask("POST", "/agent", body);
  assert.equal(again.json.turn.status, "completed");
  assert.equal(drivers.claude.log.length, 1);
  assert.equal((await server.ask("POST", "/agent", { ...body, question: "other" })).json.code, "request_conflict");
  const unknown = await server.ask("POST", "/agent", question(chat, "x", { recover_only: true }));
  assert.deepEqual([unknown.status, unknown.json.code], [404, "answer_unavailable"]);
});

/** Nobody has looked since the sign-in, and the first who asks waits until `let go`. */
function slowSignIn(app) {
  const { refusal, seen } = app.providers;
  let go, asked = 0;
  const wait = new Promise((resolve) => { go = resolve; });
  app.providers.refusal = () => "signed_out";
  app.providers.seen = async () => {
    asked += 1;
    if (asked === 1) await wait;
    app.providers.refusal = refusal;
  };
  return { go: () => { app.providers.seen = seen; go(); }, waits: () => asked === 1 };
}

test("the same question twice while the sign-in is looked up: one answer", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const asked = question(chat, "Hello");
  const signIn = slowSignIn(app);
  const first = server.ask("POST", "/agent", asked);
  await until(signIn.waits);
  assert.equal((await server.ask("POST", "/agent", asked)).frames.at(-1).type, "final");
  signIn.go();
  const late = await first;
  assert.deepEqual([late.status, late.json.turn.status], [200, "completed"]);
  assert.equal(drivers.claude.log.length, 1);
  assert.equal(app.store.get(chat).turns.length, 1);
});

test("a cut line at any point loses nothing", async (t) => {
  // Slower than elsewhere: with quick ticks, a crowded computer that stands still for a second counts as one that slept, and cuts the line itself.
  const { server, app } = await computer(t, { times: { tick: 1000, quiet: 200 } });
  for (const frame of ["accepted", "started", "delta", "final"]) {
    const chat = await newChat(server);
    const body = question(chat, "slow");
    const answer = server.request("POST", "/agent", body);
    await until(() => answer.text().includes(`event: ${frame}`), 20_000);
    const seen = frames(answer.text());
    const lines = server.lines;
    server.cut();
    await until(() => server.lines > lines && app.link.up);
    let after = seen.at(-1)?.seq || 0;
    let text = seen.filter(({ type }) => type === "delta").map(({ data }) => data.text).join("");
    for (;;) {
      const { json } = await server.ask("GET", `/agent/chats/${chat}/live?request_id=${body.client_request_id}&after=${after}`);
      assert.equal(json.known, true);
      if (json.reset) text = json.reset.text;
      for (const event of json.events) if (event.type === "delta") text += event.data.text;
      after = json.last_seq;
      if (json.done) break;
      await sleep(20);
    }
    const saved = (await server.ask("POST", "/agent", { ...body, recover_only: true })).json;
    assert.equal(saved.turn.status, "completed");
    assert.equal(text, saved.response, `cut after ${frame}`);
  }
});

test("leaving the page ends the request, not the answer", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  server.tell({ t: "cancel", id: answer.id });
  const { running } = await conversation(server, chat);
  assert.equal(running.client_request_id, body.client_request_id);
  assert.ok(Date.parse(running.created_at) <= Date.now(), "whoever follows it goes on counting from its start");
  assert.deepEqual(running.agent_settings, { selection: { model_id: "plan:claude:opus", reasoning_effort: "default" }, file_ids: [], project: { id: "", name: "", access: "own" } });
  await until(async () => (await conversation(server, chat)).running === null);
  assert.equal((await conversation(server, chat)).turns[0].status, "completed");
});

test("Stop, also twice, also before the question", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const stop = (request) => server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {});
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  assert.equal((await stop(body.client_request_id)).json.status, "stopping");
  await stop(body.client_request_id);
  const { data } = last(await answer.finish());
  assert.deepEqual([data.code, data.recovery_state, data.saved_answer.turn.status], ["cancelled", "saved", "failed"]);
  assert.ok(data.saved_answer.response.startsWith("Hello"), "the text so far stays");
  assert.equal((await stop(body.client_request_id)).json.status, "not_running");
  const late = question(chat, "hi");
  await stop(late.client_request_id);
  assert.deepEqual([(await server.ask("POST", "/agent", late)).json.code], ["cancelled"]);
});

test("a message right after a Stop waits for the stopped answer and is answered once", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const stopped = question(chat, "slow linger");
  const first = server.request("POST", "/agent", stopped);
  await until(() => first.text().includes("event: delta"));
  const next = question(chat, "hi");
  // One that is answered is never waited for: nobody stopped it.
  assert.equal((await server.ask("POST", "/agent", next)).json.code, "busy");
  await server.ask("POST", `/agent/chats/${chat}/requests/${stopped.client_request_id}/stop`, {});
  // The same one twice, as a page that heard nothing sends it.
  const [one, two] = await Promise.all([server.ask("POST", "/agent", next), server.ask("POST", "/agent", next)]);
  assert.deepEqual([one, two].map((answer) => answer.json?.code || last(answer).type).sort(), ["final", "request_running"]);
  const { turns } = await conversation(server, chat);
  assert.deepEqual(turns.map((turn) => [turn.question, turn.status]).sort(), [["hi", "completed"], ["slow linger", "failed"]]);
  assert.equal(drivers.claude.log.length, 2);

  // Longer than that nothing waits here, and nothing has begun.
  app.api.closing = 50;
  const again = question(chat, "slow linger");
  const second = server.request("POST", "/agent", again);
  await until(() => second.text().includes("event: delta"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${again.client_request_id}/stop`, {});
  assert.equal((await server.ask("POST", "/agent", question(chat, "too soon"))).json.code, "busy");
  await second.finish();
  assert.equal((await conversation(server, chat)).turns.length, 3);
});

test("the same message that comes twice while a file still goes back in its chat is answered once", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const waits = held(app);
  const next = question(chat, "hi");
  const both = [server.ask("POST", "/agent", next), server.ask("POST", "/agent", next)];
  await waits.reached;
  waits.go();
  assert.deepEqual((await Promise.all(both)).map((answer) => answer.json?.code || last(answer).type).sort(), ["final", "request_running"]);
  assert.deepEqual([(await conversation(server, chat)).turns.length, drivers.claude.log.length], [1, 1]);
});

test("a chat deleted while a message waits in it for a stopped answer takes no message", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const stopped = question(chat, "slow linger");
  const first = server.request("POST", "/agent", stopped);
  await until(() => first.text().includes("event: delta"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${stopped.client_request_id}/stop`, {});
  const waiting = server.ask("POST", "/agent", question(chat, "hi"));
  assert.equal((await server.ask("DELETE", `/chats/${chat}`)).status, 200);
  assert.ok(["cancelled", "chat_not_found"].includes((await waiting).json.code));
  assert.equal(fs.existsSync(app.store.path(chat)), false);
});

test("a Stop before its question also holds after the program was started again, and with a full disk", async (t) => {
  const first = await computer(t);
  const { server, home } = first;
  const [early, full] = [question(await newChat(server), "hi"), question(await newChat(server), "hi")];
  const stop = (body) => server.ask("POST", `/agent/chats/${body.chat_id}/requests/${body.client_request_id}/stop`, {});
  await stop(early);
  const { write } = first.app.store;
  first.app.store.write = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  assert.equal((await stop(full)).json.status, "not_running");
  assert.equal((await server.ask("POST", "/agent", full)).json.code, "cancelled");
  first.app.store.write = write;
  await first.app.stop();
  const again = await computer(t, { server, home });
  assert.equal((await server.ask("POST", "/agent", early)).json.code, "cancelled");
  assert.deepEqual((await conversation(server, early.chat_id)).turns, []);
  // It holds for this one message: the next one in the chat is answered.
  assert.equal(last(await server.ask("POST", "/agent", question(early.chat_id, "hello"))).type, "final");
  assert.equal(again.app.store.get(early.chat_id).turn_count, 1);
});

test("a note cannot overtake the main question before dispatch", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const opening = Promise.withResolvers(), release = Promise.withResolvers();
  drivers.claude.before = () => { opening.resolve(); return release.promise; };
  const body = question(chat, "finish-on-note");
  const answer = server.request("POST", "/agent", body);
  await opening.promise;
  const run = app.runs.running.get(chat);
  const sent = [], note = run.session.note.bind(run.session);
  run.session.note = (id, text) => {
    sent.push([text, drivers.claude.log.length]);
    return note(id, text);
  };
  const added = await app.runs.note(chat, body.client_request_id, { id: "0123456789ab", text: "also B" });
  release.resolve();
  assert.equal(added, true);
  assert.equal(last(await answer.finish()).type, "final");
  assert.deepEqual(sent, [["also B", 1]]);
});

test("late commentary cannot retract the text visible at Stop", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "hush late commentary", { model_id: "plan:chatgpt:gpt-test" });
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  const { saved_answer: saved } = last(await answer.finish()).data;
  assert.equal(saved.response, "Hello");
  assert.ok(!saved.turn.agent_activity.some(({ text }) => text === "Hello late"));
});

test("a note reaches the running answer once", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const notes = `/agent/chats/${chat}/requests/${body.client_request_id}/notes`;
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  const note = { text: "and shorter", note_id: "0123456789ab" };
  assert.deepEqual((await server.ask("POST", notes, note)).json, { status: "added", id: note.note_id });
  await server.ask("POST", notes, note);
  assert.equal((await server.ask("POST", `${notes}/${note.note_id}/now`, {})).json.status, "now");
  const made = (await server.ask("POST", notes, { text: "without an id" })).json;
  assert.match(made.id, /^[0-9a-f]{12}$/);
  const { response, turn } = last(await answer.finish()).data;
  assert.equal(response.split("[and shorter]").length, 2);
  assert.ok(turn.agent_activity.some((item) => item.id.endsWith(`/note-${note.note_id}`) && item.from_user && item.text === note.text));
  assert.equal((await server.ask("POST", notes, note)).json.status, "added", "a repeat after the end is no new message");
  assert.deepEqual((await server.ask("POST", notes, { text: "late" })).json.code, "not_running");
});

test("a crash ends the answer as interrupted and never repeats it", async (t) => {
  const { server, app, home, drivers } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  // A crash runs no code of ours: the line just ends and nothing more is written.
  app.runs.keep(app.runs.running.get(chat));
  app.runs.store = { ...app.store, get: () => null, known: () => null, gone: () => false, saveTurn() {}, save() {} };
  app.runs.drive = async () => {};
  app.link.stop();
  const next = await computer(t, { server, home });
  const [turn] = (await conversation(server, chat)).turns;
  assert.deepEqual([turn.status, turn.error_code, turn.agent_failure.code], ["failed", "interrupted", "interrupted"]);
  assert.ok(turn.consensus.startsWith("Hello"));
  const live = (await server.ask("GET", `/agent/chats/${chat}/live?request_id=${body.client_request_id}&after=3`)).json;
  assert.deepEqual([live.known, live.last_seq], [false, 3]);
  assert.equal((await server.ask("POST", "/agent", { ...body, recover_only: true })).json.turn.status, "failed");
  assert.equal((await server.ask("POST", "/agent", body)).json.code, "answer_unavailable");
  assert.equal(drivers.claude.log.length, 1);
  assert.equal(next.drivers.claude.log.length, 0);
});

test("closing the program keeps the text it has", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow"));
  await until(() => answer.text().includes("event: delta"));
  app.stop();
  await computer(t, { server, home });
  assert.equal((await conversation(server, chat)).turns[0].error_code, "interrupted");
});

test("both plans work in one chat and tell each other what happened", async (t) => {
  const { server, drivers, app } = await computer(t);
  const chat = await newChat(server);
  const ask = (text, model) => server.ask("POST", "/agent", question(chat, text, { model_id: model }));
  await ask("first", "plan:claude:opus");
  const warm = app.runs.warm.session;
  await ask("second", "plan:claude:opus");
  assert.equal(app.runs.warm.session, warm, "the program of the last chat stays ready");
  await ask("third", "plan:chatgpt:gpt-test");
  assert.equal(warm.alive, false);
  await ask("fourth", "plan:claude:opus");
  const [one, two, three, four] = [...drivers.claude.log.slice(0, 2), drivers.chatgpt.log[0], drivers.claude.log[2]];
  assert.ok(!one.text.includes("earlier_in_this_chat") && !two.text.includes("earlier_in_this_chat"));
  assert.ok(three.text.includes("Person: first") && three.text.includes("Person: second") && three.text.includes("Claude Opus"));
  assert.ok(four.text.includes("Person: third") && !four.text.includes("Person: second"));
  assert.equal(four.session, one.id, "Claude goes on in its own session");
  assert.equal(one.workspace, three.workspace);
  assert.match(three.instructions, /"GPT Test" \(model ID: gpt-test\)/);
  assert.match(four.instructions, /"Claude Opus" \(model ID: opus\)/);
  await ask("fifth", "plan:claude:sonnet");
  const fifth = drivers.claude.log.at(-1);
  assert.equal(fifth.session, one.id);
  assert.match(fifth.instructions, /"Claude Sonnet" \(model ID: sonnet\)/);
  assert.doesNotMatch(fifth.instructions, /Claude Opus|gpt-test/);
});

test("a session the provider lost is rebuilt from the chat here", async (t) => {
  const { server, drivers, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "first"));
  app.runs.closeWarm();
  const { type, data } = last(await server.ask("POST", "/agent", question(chat, "lost")));
  assert.equal(type, "final");
  assert.equal(data.turn.position, 2);
  const [, tried, fresh] = drivers.claude.log;
  assert.ok(tried.session && !fresh.session && fresh.text.includes("Person: first"));
});

test("a record that fits its model no longer and cannot be shortened gives way to the chat here", async (t) => {
  const { server, drivers, app } = await computer(t);
  for (const warm of [true, false]) {
    const chat = await newChat(server);
    const ask = async (text) => last(await server.ask("POST", "/agent", question(chat, text)));
    await ask("first");
    if (!warm) app.runs.closeWarm();
    const from = drivers.claude.log.length;
    const { type, data } = await ask("overfull");
    assert.deepEqual([type, data.turn.position, data.turn.status], ["final", 2, "completed"]);
    const [tried, fresh, ...more] = drivers.claude.log.slice(from);
    assert.ok(!tried.text.includes("Person: first") && !fresh.session && fresh.text.includes("Person: first"));
    assert.equal(more.length, 0);
    assert.equal(app.store.get(chat).sessions.claude.id, fresh.id);
    // From then on the chat goes on in the new record.
    assert.equal((await ask("third")).type, "final");
    assert.ok(!drivers.claude.log.at(-1).text.includes("earlier_in_this_chat"));
  }
});

test("a turn says what another provider got of the chat as it took over, and nothing where the same one goes on", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server), handed = (position) => app.store.turn(chat, position).agent_handoff;
  await server.ask("POST", "/agent", question(chat, "one"));
  await server.ask("POST", "/agent", question(chat, "and now"));
  assert.equal(handed(2), undefined);
  await server.ask("POST", "/agent", question(chat, "go on", { model_id: "plan:chatgpt:gpt-test" }));
  assert.deepEqual(handed(3), { turns: 2, of: 2 });
  await server.ask("POST", "/agent", question(chat, "back"));
  assert.deepEqual(handed(4), { turns: 1, of: 1, back: true });
});

test("a file that is no longer there and turns that were too long are named as such", () => {
  const files = [{ name: "a.pdf", placed: "a-1.pdf" }, { name: "b.pdf" }, { name: "a.pdf", open: true }];
  assert.deepEqual(handedOver({ count: 5, files }, 2, false), { turns: 2, of: 5, files: ["a.pdf"], missing: ["b.pdf"] });
  const counted = {}, turn = (words, length) => ({ question: words, assistant_response: "x".repeat(length), agent_settings: {} });
  withHistory([turn("one", 150_000), turn("two", 90_000)], "now", "", counted);
  assert.equal(counted.told, 1);
});

test("a model that gets only the end of a long chat is told so", () => {
  const turn = (question, length) => ({ question, assistant_response: "x".repeat(length), agent_settings: {} });
  const told = (...turns) => withHistory(turns, "now");
  assert.doesNotMatch(told(turn("one", 10), turn("two", 10)), /too long to stand here/);
  assert.match(told(turn("one", 150_000), turn("two", 90_000)), /^<earlier_in_this_chat>\n\[The first message and its answer are too long/);
  const three = told(turn("one", 10), turn("two", 150_000), turn("three", 90_000));
  assert.match(three, /The first 2 messages and their answers are too long/);
  assert.ok(three.includes("Person: three") && !three.includes("Person: one"));
  const added = { ...turn("one", 300_000), agent_activity: [{ kind: "progress", from_user: true, text: "only in blue" }, { kind: "progress", text: "a thought" }] };
  assert.match(told(added), /Person: one\n\nPerson, while it was being answered: only in blue\n\nAnswer/);
  assert.ok(!told(added).includes("a thought"));
  const many = { ...turn("one", 10), agent_activity: Array.from({ length: 20 }, (_, index) => ({ kind: "progress", from_user: true, text: `${"y".repeat(4000)} wish ${index}.` })) };
  assert.ok(told(many).includes("wish 19.") && !told(many).includes("wish 0."));
});

test("too much stays too much: no second try without an earlier record, after words, or twice", async (t) => {
  const { server, drivers } = await computer(t);
  const run = async (...texts) => {
    const chat = await newChat(server);
    const from = drivers.claude.log.length;
    let answer;
    for (const text of texts) answer = last(await server.ask("POST", "/agent", question(chat, text)));
    return [answer.data.code, drivers.claude.log.length - from];
  };
  assert.deepEqual(await run("overfull always"), ["too_large", 1]);
  assert.deepEqual(await run("first", "overfull half done"), ["too_large", 2]);
  assert.deepEqual(await run("first", "overfull half said"), ["too_large", 2]);
  assert.deepEqual(await run("first", "overfull always"), ["too_large", 3]);
});

test("what the person added and the answer has read is not lost by beginning anew", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "first"));
  const body = question(chat, "overfull listening");
  const answer = server.request("POST", "/agent", body);
  await until(() => drivers.claude.log.length === 2);
  await until(async () => (await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, { text: "only in blue", note_id: "0123456789ab" })).status === 200);
  assert.equal(last(await answer.finish()).data.code, "too_large");
  await server.ask("POST", "/agent", question(chat, "third"));
  assert.equal(drivers.claude.log.length, 3);
});

test("a cut-off answer goes on although its record is too large or lost", async (t) => {
  for (const word of ["overfull", "lost"]) {
    const { server, drivers, app } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "first"));
    await server.ask("POST", "/agent", question(chat, "crash"));
    app.runs.closeWarm();
    const turn = app.store.turn(chat, 2).id;
    assert.equal(last(await server.ask("POST", "/agent", question(chat, word, { resume: true, turn }))).type, "final", word);
    const { text, session } = drivers.claude.log.at(-1);
    assert.ok(!session && text.includes("Person: first") && text.includes("<answer_cut_off>"));
  }
});

test("an earlier file that is laid out again for a lost session is no work of the answer", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"));
  await server.ask("POST", "/agent", question(chat, "first", { file_ids: [file] }));
  app.runs.closeWarm();
  const { folder } = app.store.get(chat);
  const [name] = fs.readdirSync(folder).filter((one) => one.startsWith("a-"));
  fs.rmSync(path.join(folder, name));
  const first = app.store.turn(chat, 1);
  delete first.attachments[0].placed;
  app.store.saveTurn(first);
  const { turn } = last(await server.ask("POST", "/agent", question(chat, "lost"))).data;
  assert.equal(fs.readdirSync(folder).filter((one) => one.startsWith("a-")).length, 1);
  assert.deepEqual([turn.changes, turn.agent_activity.filter((item) => item.name === "vm_share_file")], [undefined, []]);
});

test("a session the provider lost is not rebuilt in a folder that was exchanged meanwhile", async (t) => {
  const { server, drivers, app } = await computer(t);
  const chat = await newChat(server);
  const ask = (text, more) => server.ask("POST", "/agent", question(chat, text, { model_id: "plan:chatgpt:gpt-test", ...more }));
  const file = "ab".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=a.txt`, Buffer.from("hello"));
  await ask("first", { file_ids: [file] });
  app.runs.closeWarm();
  const { folder } = app.store.get(chat);
  // It has to lie there once more, and only the one the question lies in may get it.
  const turn = app.store.turn(chat, 1);
  delete turn.attachments[0].placed;
  app.store.saveTurn(turn);
  drivers.chatgpt.before = () => { drivers.chatgpt.before = null; fs.renameSync(folder, `${folder}-old`); fs.mkdirSync(folder); };
  assert.equal(last(await ask("lost")).data.code, "folder_gone");
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("limits and sign-ins", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const { data } = last(await server.ask("POST", "/agent", question(chat, "limit")));
  assert.deepEqual([data.code, data.resets_at], ["limit_reached", "2030-03-17T17:46:40.000Z"]);
  assert.equal(data.saved_answer.turn.agent_failure.resets_at, data.resets_at);
  await until(() => server.said.some((message) => message.t === "providers" && message.providers.claude.state === "limited"));
  drivers.claude.signedIn = false;
  assert.equal(last(await server.ask("POST", "/agent", question(chat, "signedout"))).data.code, "signed_out");
  await until(() => app.providers.states.claude.state === "signed_out");
  const refused = await server.ask("POST", "/agent", question(chat, "x"));
  assert.deepEqual([refused.status, refused.json.code], [409, "signed_out"]);
  assert.equal((await server.ask("POST", "/agent", question(chat, "x", { model_id: "plan:chatgpt:other" }))).json.code, "model_unavailable");
  for (const model of ["opus", "plan:claude:--help", "plan:other:x", "plan:claude:../x"]) {
    assert.equal((await server.ask("POST", "/agent", question(chat, "x", { model_id: model }))).status, 422, model);
  }
});

/** Holds back what the end of an answer in this chat waits for. */
function holdBack(app, chat) {
  const finish = app.changes.finish.bind(app.changes);
  let go;
  const free = new Promise((resolve) => { go = resolve; });
  app.changes.finish = async (job) => { if (job.chat === chat) await free; return finish(job); };
  return go;
}

test("a used-up plan is asked by nobody else from the moment its provider says so", async (t) => {
  const { app, server, drivers } = await computer(t);
  const [waits, spent] = [await newChat(server), await newChat(server)];
  const go = holdBack(app, spent);
  let open;
  drivers.claude.before = () => { drivers.claude.before = null; return new Promise((resolve) => { open = resolve; }); };
  const first = server.request("POST", "/agent", question(waits, "hi"));
  await until(() => open);
  const second = server.request("POST", "/agent", question(spent, "limit"));
  await until(() => app.providers.states.claude.state === "limited");
  assert.ok(app.runs.running.has(spent), "its own end still waits for the list of changed files");
  open();
  assert.equal(last(await first.finish()).data.code, "limit_reached");
  assert.deepEqual(drivers.claude.log.map(({ text }) => text), ["limit"]);
  go();
  assert.equal(last(await second.finish()).data.code, "limit_reached");
});

/** The next question to this plan waits right before it is asked. Resolves to what lets it go on. */
function waiting(driver) {
  let open;
  driver.before = () => { driver.before = null; return new Promise((resolve) => { open = resolve; }); };
  return until(() => open).then(() => open);
}

test("a refusal counts before the answer is over, and an answer that comes all the same lifts it", async (t) => {
  const { app, server, drivers } = await computer(t);
  const [waits, spent] = [await newChat(server), await newChat(server)];
  const ready = waiting(drivers.claude);
  const first = server.request("POST", "/agent", question(waits, "hi"));
  const open = await ready;
  const asked = question(spent, "limit hush");
  const second = server.request("POST", "/agent", asked);
  await until(() => app.providers.states.claude.state === "limited");
  open();
  assert.equal(last(await first.finish()).data.code, "limit_reached");
  await server.ask("POST", `/agent/chats/${spent}/requests/${asked.client_request_id}/stop`, {});
  assert.equal(last(await second.finish()).data.code, "cancelled");
  assert.deepEqual([drivers.claude.log.map(({ text }) => text), app.providers.states.claude.state], [["limit hush"], "limited"]);
  const { open: real } = drivers.claude;
  drivers.claude.open = async (options) => Object.assign(await real.call(drivers.claude, options), {
    ask: async (_text, emit) => { emit({ k: "spent", resets_at: 1_900_000_000 }); return { k: "done", text: "Paid otherwise.", session: "s", model: "opus" }; },
  });
  assert.equal(last(await server.ask("POST", "/agent", question(await newChat(server), "hi"))).type, "final");
  assert.equal(app.providers.states.claude.state, "ready");
});

test("a question that waited while the plan was used up does not close it again", async (t) => {
  const { app, server, drivers } = await computer(t);
  const [waits, other] = [await newChat(server), await newChat(server)];
  const ready = waiting(drivers.claude);
  const first = server.request("POST", "/agent", question(waits, "hi"));
  const open = await ready;
  await server.ask("POST", "/agent", question(other, "limit"));
  assert.equal(last(await server.ask("POST", "/agent", question(other, "hi"))).type, "final");
  assert.equal(app.providers.states.claude.state, "ready");
  open();
  assert.equal(last(await first.finish()).data.code, "limit_reached");
  assert.equal(app.providers.states.claude.state, "ready");
});

test("what a provider program still says after this one began to close changes nothing", async (t) => {
  for (const result of [{ k: "failed", code: "session_lost" }, { k: "done", text: "late", session: "late", model: "opus" }]) {
    const { app, server, drivers } = await computer(t);
    const chat = await newChat(server);
    await server.ask("POST", "/agent", question(chat, "hi"));
    app.runs.closeWarm();
    const { open } = drivers.claude;
    let go;
    drivers.claude.open = async (options) => Object.assign(await open.call(drivers.claude, options), {
      ask: async (_text, emit) => {
        await new Promise((resolve) => { go = resolve; });
        for (const event of [{ k: "session", id: "late" }, { k: "text", text: "late" }]) emit(event);
        return result;
      },
    });
    server.request("POST", "/agent", question(chat, "again"));
    await until(() => go);
    const { finished } = app.runs.running.get(chat);
    await app.runs.shutdown();
    const kept = () => [app.store.get(chat), app.store.turn(chat, 2)].map((value) => JSON.stringify(value));
    const before = kept();
    go();
    await finished;
    assert.deepEqual(kept(), before);
    assert.equal(app.store.turn(chat, 2).error_code, "interrupted");
  }
});

test("a Stop counts until the very end of an answer", async (t) => {
  const { app, server } = await computer(t);
  const chat = await newChat(server);
  const go = holdBack(app, chat);
  const asked = question(chat, "hi");
  const answer = server.request("POST", "/agent", asked);
  await until(() => app.runs.running.get(chat)?.outcomeCounted);
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/${asked.client_request_id}/stop`, {})).status, 200);
  go();
  const { data } = last(await answer.finish());
  assert.equal(data.code, "cancelled");
  assert.match(data.saved_answer.turn.assistant_response, /^Hello/);
});

test("closing the program waits for a provider program that nobody has asked yet", async (t) => {
  for (const early of [true, false]) {
    const { app, server, drivers } = await computer(t);
    const open = drivers.claude.open.bind(drivers.claude);
    let [opened, go, closed, leave] = [false, () => {}, false, () => {}];
    drivers.claude.open = async (options) => {
      const session = await open(options);
      opened = true;
      session.gone = new Promise((resolve) => { leave = resolve; });
      session.close = () => { closed = true; };
      if (early) await new Promise((resolve) => { go = resolve; });
      return session;
    };
    // Open, and the folder is still being looked at.
    if (!early) { const { begin } = app.changes; app.changes.begin = (job) => Object.assign(begin.call(app.changes, job), { ready: new Promise(() => {}) }); }
    server.request("POST", "/agent", question(await newChat(server), "hi"));
    await until(() => opened);
    await sleep(20);
    let over = false;
    const end = app.runs.shutdown().then(() => { over = true; });
    go();
    await until(() => closed);
    await sleep(20);
    assert.equal(over, false);
    leave();
    await end;
    assert.equal(drivers.claude.log.length, 0);
  }
});

test("a plan the server closed starts nothing and stops", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow"));
  await until(() => answer.text().includes("event: delta"));
  server.welcome({ providers: ["chatgpt"] });
  assert.equal(last(await answer.finish()).data.code, "not_eligible");
  assert.equal((await server.ask("POST", "/agent", question(chat, "x"))).json.code, "not_eligible");
  assert.deepEqual(Object.keys(app.providers.shown()), ["chatgpt"]);
});

test("without a line an answer ends after the local limit", async (t) => {
  const { server, app } = await computer(t, { unlinkedLimit: 40 });
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  server.greet = false;
  server.cut();
  await until(() => app.runs.idle);
  server.greet = true;
  server.cut();
  await until(() => app.link.up);
  assert.equal((await conversation(server, chat)).turns[0].error_code, "device_offline");
});

test("a lost receipt identifies the original attachment even after the upload is gone", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const id = "ab".repeat(16);
  const upload = await server.ask("PUT", `/files/${chat}/${id}?name=plan.txt`, Buffer.from("hello"));
  const body = question(chat, "read it", { file_ids: [upload.json.file.id] });
  assert.equal(last(await server.ask("POST", "/agent", body)).type, "final");
  app.store.dropFile(chat, id);
  const { file_ids, ...legacy } = body;
  assert.equal((await server.ask("POST", "/agent", { ...legacy, recover_only: true })).status, 200);
  for (const recover_only of [true, false]) {
    const again = await server.ask("POST", "/agent", { ...body, recover_only });
    assert.deepEqual(again.json.turn.agent_settings.file_ids, file_ids);
    const other = await server.ask("POST", "/agent", { ...body, recover_only, file_ids: ["cd".repeat(16)] });
    assert.deepEqual([other.status, other.json.code], [409, "request_conflict"]);
  }
  assert.equal(drivers.claude.log.length, 1);
  assert.equal((await conversation(server, chat)).turns.length, 1);
});

test("five current pictures stay first even after ten pictures in the same chat", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  for (let batch = 0; batch < 3; batch++) {
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const id = (batch * 5 + i + 1).toString(16).repeat(32);
      const put = await server.ask("PUT", `/files/${chat}/${id}?name=photo-${batch}-${i}.png`, png);
      ids.push(put.json.file.id);
    }
    const body = question(chat, "look at these", { file_ids: ids, ...(batch === 2 ? { model_id: "plan:chatgpt:gpt-test" } : {}) });
    const answer = await server.ask("POST", "/agent", body);
    assert.deepEqual(last(answer).data.turn.agent_settings.file_ids, ids);
  }
  const [{ attachments }] = drivers.chatgpt.log;
  assert.deepEqual(attachments.map(file => file.name.slice(0, 9)), [2, 1].flatMap(batch =>
    Array.from({ length: 5 }, (_, i) => `photo-${batch}-${i}`)));
});

test("current text attachments get room before history on a provider switch", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const first = "ab".repeat(16), second = "cd".repeat(16);
  const put = async (id, data) => server.ask("PUT", `/files/${chat}/${id}?name=note.txt`, Buffer.from(data));
  await put(first, "old".repeat(33_330));
  await server.ask("POST", "/agent", question(chat, "read one", { file_ids: [first] }));
  await put(second, "use the current text");
  await server.ask("POST", "/agent", question(chat, "read two", { model_id: "plan:chatgpt:gpt-test", file_ids: [second] }));
  const [{ attachments }] = drivers.chatgpt.log;
  assert.equal(attachments.length, 2);
  assert.ok(attachmentsFor(attachments, { commands: false }).text.includes("use the current text"));
});

test("attachments go in under a name of their own", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const id = "ab".repeat(16);
  const put = (name, bytes = Buffer.from("hello")) => server.ask("PUT", `/files/${chat}/${id}?name=${encodeURIComponent(encodeURIComponent(name))}`, bytes);
  assert.deepEqual((await put("../../CLAUDE.md")).json.file.name, "CLAUDE.md");
  const answer = await server.ask("POST", "/agent", question(chat, "read it", { file_ids: [id] }));
  const [{ attachments, workspace }] = drivers.claude.log;
  assert.deepEqual(attachments.map((file) => file.name), ["CLAUDE-ababab.md"]);
  assert.equal(fs.readFileSync(path.join(workspace, attachments[0].name), "utf8"), "hello");
  assert.deepEqual(last(answer).data.turn.attachments, [{ name: "CLAUDE.md", mime: "text/markdown", size: 5, id }]);
  assert.deepEqual(last(answer).data.turn.agent_settings.file_ids, [id]);
  assert.equal((await server.ask("GET", `/files/${chat}/${id}`)).text, "hello");
  assert.equal((await server.ask("POST", "/agent", question(chat, "x", { file_ids: ["cd".repeat(16)] }))).status, 422);
  assert.equal((await server.ask("PUT", `/files/${chat}/${"cd".repeat(16)}?name=big`, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
});

test("names, pins, pages and temporary chats", async (t) => {
  const { server, app } = await computer(t);
  const chats = [];
  for (let i = 0; i < 5; i += 1) {
    chats.push(await newChat(server, { title: `Chat ${i}` }));
    await server.ask("POST", "/agent", question(chats[i], "hi"));
  }
  const secret = await newChat(server, { temporary: true });
  assert.equal(last(await server.ask("POST", "/agent", question(secret, "hi"))).data.temporary, true);
  await server.ask("PATCH", `/bookmarks/${chats[1]}/title`, { title: "  New   name " });
  assert.equal((await server.ask("PATCH", `/bookmarks/${chats[0]}/pin`, { pinned: true })).json.bookmark.pinned, true);
  const seen = [];
  let cursor = "";
  do {
    const { json } = await server.ask("GET", `/bookmarks?limit=2&cursor=${cursor}`);
    seen.push(...json.bookmarks);
    assert.equal(json.pinned.length, cursor ? 0 : 1);
    cursor = json.next_cursor;
  } while (cursor);
  assert.deepEqual(seen.map((entry) => entry.id), [...chats].reverse());
  assert.deepEqual([seen[3].title, seen[3].title_source], ["New name", "user"]);
  assert.equal((await server.ask("GET", "/bookmarks?cursor=nonsense")).status, 400);
  for (let i = 0; i < 2; i += 1) await server.ask("POST", "/agent", question(chats[0], "hi"));
  const first = (await server.ask("GET", `/bookmarks/${chats[0]}/conversation?limit=2`)).json;
  const rest = (await server.ask("GET", `/bookmarks/${chats[0]}/conversation?limit=2&cursor=${first.next_cursor}`)).json;
  assert.deepEqual([...first.turns, ...rest.turns].map((turn) => turn.position), [1, 2, 3]);
  assert.equal(rest.has_more, false);

  app.store.save({ ...app.store.get(secret), updated_at: new Date(Date.now() - 25 * 3600_000).toISOString() });
  app.clean();
  await until(() => !app.store.get(secret));
});

test("deleting a chat takes its records and leaves the user's files", async (t) => {
  const { server, app, drivers } = await computer(t);
  const [empty, full] = [await newChat(server), await newChat(server)];
  await server.ask("POST", "/agent", question(empty, "hi"));
  await server.ask("POST", "/agent", question(full, "file"));
  const folders = [empty, full].map((id) => app.store.get(id).folder);
  assert.equal((await server.ask("DELETE", `/chats/${empty}`)).json.folder_kept, false);
  assert.equal((await server.ask("DELETE", `/chats/${full}`)).json.folder_kept, true);
  assert.deepEqual(folders.map((folder) => fs.existsSync(folder)), [false, true]);
  assert.deepEqual(drivers.claude.forgotten, folders);
  assert.equal(fs.existsSync(app.store.path(full)), false);
  assert.equal((await server.ask("DELETE", `/chats/${full}`)).status, 404);
  // Deleting while it still answers ends the answer first.
  const busy = await newChat(server);
  const answer = server.request("POST", "/agent", question(busy, "slow"));
  await until(() => answer.text().includes("event: delta"));
  assert.equal((await server.ask("DELETE", `/chats/${busy}`)).status, 200);
  await sleep(50);
  assert.equal(fs.existsSync(app.store.path(busy)), false);
});

test("a result too large to download is named in the answer", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  app.runs.known.value = { language: "de" };
  const answer = await server.ask("POST", "/agent", question(chat, "huge"));
  const { response } = last(answer).data;
  assert.ok(response.includes("`film.bin` liegt auf deinem Computer im Chat-Ordner `huge-"), response);
  assert.equal(answer.frames.filter((frame) => frame.type === "delta").map((frame) => frame.data.text).join(""), response);
  assert.deepEqual((await server.ask("GET", `/files/${chat}`)).json.files, []);
});

test("the list shows who answered last, not who is only trying", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const shown = async () => (await server.ask("GET", "/bookmarks")).json.bookmarks.find((row) => row.id === chat)?.provider;
  const ask = async (text, model) => (await server.ask("POST", "/agent", question(chat, text, { model_id: `plan:${model}` }))).frames.at(-1);
  const first = await ask("hello", "claude:opus");
  assert.equal(first.data.bookmark_meta.provider, "claude");
  const second = await ask("hello", "chatgpt:gpt-test");
  assert.deepEqual([second.type, second.type === "final" ? second.data.bookmark_meta.provider : "", await shown()], ["final", "chatgpt", "chatgpt"]);
  await ask("limit", "claude:opus");
  assert.equal(await shown(), "chatgpt");
});

test("only unread messages fill the queue and a repeat needs no extra slot", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, "two-batches");
  const path = `/agent/chats/${chat}/requests/${body.client_request_id}`;
  const answer = server.request("POST", "/agent", body);
  await until(() => answer.text().includes("event: delta"));
  const send = (i) => server.ask("POST", `${path}/notes`, { text: `message ${i}`, note_id: String(i).padStart(12, "0") });
  for (let i = 0; i < 20; i++) assert.equal((await send(i)).status, 200);
  assert.equal((await send(0)).status, 200);
  assert.equal((await send(20)).json.code, "too_many_notes");
  assert.equal((await server.ask("POST", `${path}/notes/000000000000/now`, {})).json.status, "now");
  await until(() => answer.text().includes("[message 19]"));
  assert.equal((await send(20)).status, 200);
  assert.equal((await server.ask("POST", `${path}/notes/000000000020/now`, {})).json.status, "now");
  await answer.finish();
  const [turn] = (await conversation(server, chat)).turns;
  assert.deepEqual(turn.agent_activity.filter(item => item.from_user).map(item => item.text),
    Array.from({ length: 21 }, (_, i) => `message ${i}`));
});
