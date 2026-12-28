/** A provider can refuse its record before dispatch or report it missing after the question went out. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { computer, granted, newChat, question, until } from "./helpers.mjs";

const models = { claude: "plan:claude:opus", chatgpt: "plan:chatgpt:gpt-test" };
const ask = (server, chat, provider, text, more) => server.ask("POST", "/agent", question(chat, text, { model_id: models[provider], ...more }));
const lost = { k: "failed", code: "session_lost" };

/** End just the next attempt, leaving the replacement to the ordinary fake. */
function failNext(driver, fail) {
  const { open } = driver;
  driver.open = async (options) => {
    driver.open = open;
    const session = await open.call(driver, options);
    session.ask = (text, emit, { begin, hold, there }) => fail({ ...options, text, emit, begin, hold, there });
    return session;
  };
}

for (const provider of Object.keys(models)) {
  test(`${provider}: a refused resume sends the question once with history and ignores the old program`, async (t) => {
    const { server, app, drivers } = await computer(t);
    const chat = await newChat(server);
    const driver = drivers[provider];
    await ask(server, chat, provider, "first");
    app.runs.closeWarm(chat);
    let old;
    failNext(driver, (attempt) => {
      assert.equal(attempt.session, driver.log[0].id);
      old = attempt;
      return lost;
    });
    driver.before = async () => {
      assert.equal((await old.begin())?.code, "interrupted");
      assert.equal(old.there(), false);
      assert.deepEqual(await old.hold({}, Promise.resolve()), { action: "over" });
      assert.ok(!app.runs.running.get(chat).came);
      old.emit({ k: "session", id: "obsolete" });
      old.emit({ k: "text", text: "obsolete" });
    };
    const { frames } = await ask(server, chat, provider, "next question");
    assert.equal(frames.at(-1).type, "final");
    assert.equal(driver.log.length, 2);
    assert.equal(driver.log[1].session, "");
    assert.match(driver.log[1].text, /Person: first[^]*\n\nnext question$/);
    assert.doesNotMatch(JSON.stringify(frames), /obsolete/);
    assert.ok(!app.store.get(chat).past.some(({ id }) => id === "obsolete"));
  });

  for (const write of [false, true]) {
    test(`${provider}: losing the session after ${write ? "a write" : "dispatch"} waits for one confirmed continuation`, async (t) => {
      const { server, app, drivers } = await computer(t);
      const chat = await newChat(server);
      const driver = drivers[provider];
      await ask(server, chat, provider, "first");
      app.runs.closeWarm(chat);
      const file = path.join(app.store.get(chat).folder, "ledger.txt");
      failNext(driver, async ({ begin, emit, session }) => {
        assert.equal(await begin(), null);
        if (write) {
          emit({ k: "tool", name: "command", state: "running", command: "append ledger.txt", id: "step" });
          fs.appendFileSync(file, "once\n");
        }
        return { ...lost, session };
      });
      const { frames } = await ask(server, chat, provider, "add one entry");
      const { type, data } = frames.at(-1);
      assert.deepEqual([type, data.code, driver.log.length], ["error", "session_uncertain", 1]);
      const { turn } = data.saved_answer;
      assert.equal(turn.agent_failure.resumable, true);
      assert.ok(!app.store.get(chat).sessions[provider]);
      assert.ok(!app.runs.ready.has(chat));
      const click = () => server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "one-click", turn: turn.id, question: "Continue." });
      assert.equal((await click()).status, 200);
      assert.equal((await click()).status, 200);
      await until(() => app.runs.idle);
      assert.equal(driver.log.length, 2);
      const next = driver.log.at(-1);
      assert.equal(next.session, "");
      assert.match(next.text, /Person: first[^]*Person: add one entry[^]*<answer_cut_off>[^]*Check[^]*<\/answer_cut_off>\n\nContinue\.$/);
      if (write) {
        assert.match(next.text, /append ledger.txt \(cut off, may have taken effect\)/);
        assert.equal(fs.readFileSync(file, "utf8"), "once\n");
      }
    });
  }

  test(`${provider}: a missing record never reopens a revoked project`, async (t) => {
    const { server, app, drivers, folder, browser } = await granted(t);
    const chat = await newChat(server);
    const signed = browser.at(server, { id: folder, access: "folder" });
    await ask(signed, chat, provider, "first");
    app.runs.closeWarm(chat);
    const driver = drivers[provider];
    failNext(driver, () => { app.access.removeFolder(folder); return lost; });
    const { frames } = await ask(signed, chat, provider, "second");
    assert.equal(frames.at(-1).data.code, "cancelled");
    assert.equal(driver.log.length, 1);
  });
}
