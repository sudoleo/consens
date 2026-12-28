import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { writePrivate } from "../../connect/paths.mjs";
import { ChatStore } from "../../connect/store.mjs";
import { computer, newChat, question, tempDir } from "./helpers.mjs";

const full = () => Object.assign(new Error("full"), { code: "ENOSPC" });

/** The disk refuses every further replacement in this chat, even the attempt to save the error. */
function interrupt(t, store, chat, target, when, ready = () => true) {
  const { renameSync } = fs;
  let hit = false;
  const rename = t.mock.method(fs, "renameSync", (from, to) => {
    if (hit && to.startsWith(store.path(chat) + path.sep)) throw full();
    if (to !== target || !ready(from)) return renameSync(from, to);
    hit = true;
    if (when === "after") renameSync(from, to);
    throw full();
  });
  return () => {
    rename.mock.restore();
    assert.ok(hit, target);
  };
}

test("Stop fixes the last visible word even if the provider drains a token before a full disk and restart", async (t) => {
  const { app, server, home, drivers } = await computer(t);
  const chat = await newChat(server);
  const offered = Promise.withResolvers();
  let drain;
  drivers.claude.open = async () => ({
    alive: true, close() {}, stop() { drain(); },
    ask: (_words, emit) => new Promise(resolve => {
      emit({ k: "text", text: "Hello" });
      drain = () => {
        emit({ k: "text", text: " 0" });
        resolve({ k: "failed", code: "cancelled" });
      };
      offered.resolve();
    }),
  });
  const asked = question(chat, "slow");
  const pending = server.ask("POST", "/agent", asked);
  await offered.promise;
  const file = app.store.turnFile(chat, 1);
  // Stop itself reaches disk. No subsequent write makes it there.
  const free = interrupt(t, app.store, chat, file, "before", from => JSON.parse(fs.readFileSync(from)).status === "failed");
  assert.ok(app.runs.stop(chat, asked.client_request_id));
  const { frames } = await pending;
  const shown = frames.at(-1).data.saved_answer.turn;
  await app.stop();
  free();
  const next = await computer(t, { server, home });
  const saved = next.app.store.turn(chat, 1);
  assert.equal(saved.error_code, "cancelled");
  assert.equal(saved.assistant_response, "Hello");
  assert.equal(shown.assistant_response, saved.assistant_response);
  assert.equal(frames.filter(frame => frame.type === "delta").map(frame => frame.data.text).join(""), "Hello");
});

for (const fullFrom of ["receipt", "end"]) {
  test(`Stop with a late tool result and no room from the ${fullFrom} preserves the stop across restart`, async t => {
    const { app, server, home, drivers } = await computer(t);
    const chat = await newChat(server);
    const ready = Promise.withResolvers();
    const step = { k: "tool", id: "last", name: "command", command: "make report" };
    let drain;
    drivers.claude.open = async ({ workspace }) => ({
      alive: true, close() {}, stop() { drain(); },
      ask: (_words, emit) => new Promise(resolve => {
        emit({ ...step, state: "running" });
        fs.writeFileSync(path.join(workspace, "report.txt"), "finished");
        drain = () => {
          emit({ ...step, state: "succeeded", output: "ok", exit_code: 0 });
          resolve({ k: "failed", code: "cancelled" });
        };
        ready.resolve();
      }),
    });
    const asked = question(chat, "report");
    const pending = server.ask("POST", "/agent", asked);
    await ready.promise;
    const free = interrupt(t, app.store, chat, app.store.turnFile(chat, 1), "before", from => {
      const turn = JSON.parse(fs.readFileSync(from));
      return turn.status === "failed" || (fullFrom === "receipt" && turn.agent_activity.some(item => item.output === "ok"));
    });
    assert.ok(app.runs.stop(chat, asked.client_request_id));
    const data = (await pending).frames.at(-1).data;
    const shown = data.saved_answer.turn;
    assert.equal(shown.agent_activity.find(item => item.command)?.status, "succeeded");
    assert.equal(shown.agent_activity.find(item => item.name === "vm_share_file")?.path, "report.txt");
    assert.equal(app.store.turn(chat, 1).error_code, "cancelled");
    await app.stop();
    free();
    const next = await computer(t, { server, home });
    const saved = next.app.store.turn(chat, 1);
    assert.equal(saved.error_code, "cancelled");
    assert.ok(!saved.agent_failure.resumable);
    if (fullFrom === "end") {
      assert.deepEqual(shown.agent_activity, saved.agent_activity);
      assert.equal(data.code, "cancelled");
    } else {
      assert.equal(data.code, "disk_full");
      assert.ok(!shown.agent_failure.resumable);
      assert.equal(saved.agent_activity.find(item => item.command)?.status, "cancelled");
    }
  });
}

for (const when of ["before", "after"]) {
  for (const part of ["turn", "chat"]) {
    test(`full disk ${when} replacing the final ${part} preserves the committed answer on restart`, async (t) => {
      const { app, server, home } = await computer(t);
      const chat = await newChat(server), other = await newChat(server);
      await server.ask("POST", "/agent", question(chat, "first"));
      const previous = app.store.turn(chat, 1);
      const file = part === "turn" ? app.store.turnFile(chat, 2) : app.store.path(chat, "chat.json");
      const free = interrupt(t, app.store, chat, file, when, (from) => {
        const value = JSON.parse(fs.readFileSync(from));
        return part === "turn" ? value.status === "completed" : value.turn_count === 2 && value.running === 0;
      });
      const asked = question(chat, "second");
      const answer = (await server.ask("POST", "/agent", asked)).frames.at(-1);
      assert.equal((await server.ask("POST", "/agent", question(other, "unaffected"))).frames.at(-1).type, "final");
      await app.stop();
      free();

      const next = await computer(t, { server, home });
      const store = next.app.store;
      const committed = part === "chat" || when === "after";
      const head = store.get(chat), turn = store.findTurn(chat, head.turns[1]);
      assert.deepEqual(store.turn(chat, 1), previous);
      assert.deepEqual([head.turn_count, head.running, turn.client_request_id, head.unseen.turn], [2, 0, asked.client_request_id, turn.id]);
      if (committed) {
        assert.equal(turn.status, "completed");
        assert.equal(answer.type, "final");
        assert.equal(head.unseen.state, "done");
        assert.equal(head.sessions.claude.seen, 2);
        assert.equal(turn.assistant_response, answer.data.response);
      } else {
        assert.equal(answer.data.code, "disk_full");
        assert.equal(answer.data.saved_answer.turn.completed_at, undefined);
        assert.equal(answer.data.saved_answer.turn.agent_finish_reason, undefined);
        assert.equal(turn.error_code, "interrupted");
        assert.equal(head.unseen.state, "failed");
      }
      assert.equal((await server.ask("POST", "/agent", question(chat, "again"))).frames.at(-1).type, "final");
      assert.equal(next.drivers.claude.log.length, 1);
    });
  }

  for (const part of ["bytes", "metadata", "turn"]) {
    test(`full disk ${when} replacing carried ${part} allows the same upload to finish once`, async (t) => {
      const { app, server, home } = await computer(t);
      const id = "a".repeat(32), file = "b".repeat(32);
      const { json: { chat_id: chat } } = await server.ask("POST", "/chats/carried", {
        request: "carry", from: { chat: "source", entry: "one" }, turns: [{ id, status: "completed", question: "q", answer: "a" }],
      });
      const bytes = app.store.path(chat, "files", file);
      const target = { bytes, metadata: `${bytes}.json`, turn: app.store.turnFile(chat, 1) }[part];
      const free = interrupt(t, app.store, chat, target, when);
      const upload = () => server.ask("PUT", `/files/${chat}/${file}?name=table.csv&turn=${id}`, Buffer.from("1,2"));
      const result = await upload();
      await app.stop();
      free();

      const { app: next } = await computer(t, { server, home });
      const known = next.store.file(chat, file);
      assert.equal(fs.existsSync(bytes), Boolean(known));
      const committed = part === "turn" && when === "after";
      assert.equal(Boolean(known), committed);
      if (committed) {
        assert.equal(result.status, 200);
        assert.equal(next.store.findTurn(chat, id).brought[0].id, file);
      } else {
        assert.equal(result.json.code, "disk_full");
        assert.equal(next.store.findTurn(chat, id).brought, undefined);
      }
      assert.equal((await upload()).status, 200);
      assert.equal((await upload()).status, 200);
      assert.deepEqual(next.store.findTurn(chat, id).brought.map((one) => one.id), [file]);
      assert.equal(next.store.file(chat, file).size, 3);
      assert.equal(next.store.bytes(chat, file).toString(), "1,2");
    });
  }
}

for (const step of ["writeFileSync", "fsyncSync", "closeSync"]) {
  test(`a full disk during ${step} leaves the original and allows a retry`, (t) => {
    const dir = tempDir(), file = path.join(dir, "answer");
    writePrivate(file, "original");
    const real = fs[step];
    const fail = t.mock.method(fs, step, (fd) => {
      if (step === "writeFileSync") real(fd, "part");
      if (step === "closeSync") real(fd);
      throw full();
    });
    assert.throws(() => writePrivate(file, "replacement"), { code: "ENOSPC" });
    fail.mock.restore();
    assert.deepEqual(fs.readdirSync(dir), ["answer"]);
    assert.equal(fs.readFileSync(file, "utf8"), "original");
    writePrivate(file, "retry");
    assert.equal(fs.readFileSync(file, "utf8"), "retry");
  });
}

test("a replay cannot replace the bytes of a published file or leave a reference after removal", (t) => {
  const dir = tempDir(), store = new ChatStore(dir);
  const { id } = store.create({});
  const file = { id: "c".repeat(32), name: "original", size: 3 };
  store.saveFile(id, file, Buffer.from("old"));
  store.saveFile(id, file, Buffer.from("old"));
  assert.throws(() => store.saveFile(id, file, Buffer.from("new")), { code: "EEXIST" });
  assert.throws(() => store.saveFile(id, { ...file, name: "changed" }, Buffer.from("old")), { code: "EEXIST" });
  const next = new ChatStore(dir);
  assert.deepEqual(next.file(id, file.id), file);
  assert.equal(next.bytes(id, file.id).toString(), "old");

  const { rmSync } = fs;
  const fail = t.mock.method(fs, "rmSync", (target, options) => {
    if (target.endsWith(".json")) throw full();
    rmSync(target, options);
  });
  assert.throws(() => next.dropFile(id, file.id), { code: "ENOSPC" });
  fail.mock.restore();
  assert.equal(next.bytes(id, file.id).toString(), "old");
  assert.deepEqual(next.file(id, file.id), file);
});

test("only dead writers' temporary files in the chat store are removed on restart", () => {
  const dir = tempDir(), store = new ChatStore(dir);
  const { id } = store.create({});
  const files = store.path(id, "files");
  fs.mkdirSync(files);
  const base = "d".repeat(32);
  const dead = "99999999.0123abcd";
  const stay = [base, `${base}.json.${process.pid}.0123abcd`, `notes.${dead}`];
  for (const name of [...stay, `${base}.json.${dead}`]) fs.writeFileSync(path.join(files, name), "test");
  const folder = `${base}.${dead}`;
  fs.mkdirSync(path.join(files, folder));
  new ChatStore(dir);
  assert.deepEqual(fs.readdirSync(files).sort(), [...stay, folder].sort());
});
