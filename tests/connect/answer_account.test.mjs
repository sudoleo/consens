/** The driver can change accounts without touching its files, or touch them without changing accounts. */
import assert from "node:assert/strict";
import test from "node:test";

import { computer, newChat, question, until } from "./helpers.mjs";

async function setup(t, provider, model_id, options) {
  const { app, server, drivers } = await computer(t, options);
  const driver = drivers[provider];
  const person = { id: "a", mark: 0 };
  const look = driver.look.bind(driver);
  driver.look = driver.whose = async () => ({ ...await look(), owner: person.id });
  driver.marks = () => person.mark;
  await app.providers.look(provider);
  const sent = [];
  driver.log = { push: ({ text }) => sent.push({ by: person.id, text }) };
  const chat = await newChat(server);
  const ask = async (text, more) => {
    const { data } = (await server.ask("POST", "/agent", question(chat, text, { model_id, ...more }))).frames.at(-1);
    return data.code || data.turn?.status;
  };
  return { app, server, chat, driver, person, ask, sent };
}

for (const [provider, model] of [["claude", "plan:claude:opus"], ["chatgpt", "plan:chatgpt:gpt-test"]]) {
  const start = t => setup(t, provider, model);

  test(`${provider} keeps a blocked first question out of history, naming and suggestions`, async t => {
    const room = async () => true;
    const { app, chat, driver, person, ask, sent } = await setup(t, provider, model, { naming: { room }, suggesting: { room } });
    driver.before = () => { person.id = "b"; };
    assert.equal(await ask("private question"), "interrupted");
    assert.deepEqual(sent, []);
    assert.equal(app.store.turn(chat, 1).question, "private question");
    assert.equal(await ask("new question", { suggest_next: true }), "completed");
    await app.runs.suggesting.line;
    assert.deepEqual(sent, [{ by: "b", text: "new question" }]);
    for (const log of [driver.named, driver.predicted]) {
      assert.equal(log.length, 1);
      assert.match(log[0].text, /new question/);
      assert.doesNotMatch(log[0].text, /private question/);
    }
  });

  test(`${provider} leaves a blocked question out of reviews, side chats and branches`, async t => {
    const { app, server, chat, driver, person, ask, sent } = await start(t);
    driver.before = () => { person.id = "b"; };
    assert.equal(await ask("private question"), "interrupted");
    assert.equal(await ask("second"), "completed");
    assert.deepEqual(app.checks.reviews.before(app.store.turn(chat, 2)), []);
    const { beside } = app.runs;
    const history = beside.read(beside.open(chat).id).conversation();
    assert.match(history, /second/);
    assert.doesNotMatch(history, /private question/);
    const copy = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
    assert.equal(copy.status, 201);
    await server.ask("POST", "/agent", question(copy.json.chat_id, "third", { model_id: model }));
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /second[^]*third/);
    assert.doesNotMatch(sent[1].text, /private question/);
  });

  test(`${provider} binds the next message before waiting for a stopped answer`, async t => {
    const { app, person, ask, sent } = await start(t);
    const stopped = Promise.withResolvers();
    const waiting = t.mock.method(app.runs, "of", () => [{ stopping: "cancelled", finished: stopped.promise }], { times: 1 });
    const pending = ask("submitted at a");
    await until(() => waiting.mock.callCount());
    Object.assign(person, { id: "b", mark: 1 });
    await app.providers.look(provider);
    stopped.resolve();
    assert.equal(await pending, "interrupted");
    assert.deepEqual(sent, []);
  });

  test(`${provider} keeps the first confirmed account while the profile is still loading`, async t => {
    const { app, person, ask, sent } = await start(t);
    const profile = Promise.withResolvers();
    const { gate } = app.runs;
    const settled = gate.settled.bind(gate);
    const found = Promise.withResolvers();
    t.mock.method(app.runs, "readProfile", () => profile.promise);
    t.mock.method(gate, "settled", async (...args) => {
      const who = await settled(...args);
      found.resolve(who);
      return who;
    });
    person.mark += 1;
    const pending = ask("private question");
    assert.equal(await found.promise, "a");
    person.id = "b";
    await app.providers.look(provider);
    profile.resolve({});
    assert.equal(await pending, "interrupted");
    assert.deepEqual(sent, []);
  });

  for (const [initial, path, fixed] of [["a", ""], ["a", "b"], ["a", "ba"], ["b", "c"], ["a", "b", true]]) {
    test(`${provider} waits in line at ${initial}, then ${path || "no change"}${fixed ? " with unchanged marks" : ""}`, async t => {
      const { app, chat, person, ask, sent } = await start(t);
      if (initial === "b") Object.assign(person, { id: initial, mark: 1 });
      const { slots } = app.runs;
      const hold = t.mock.method(slots, "takes", () => false);
      const pending = ask("queued");
      await until(() => app.runs.running.get(chat)?.queued);
      for (const id of path) {
        person.id = id;
        if (!fixed) person.mark += 1;
        if (initial === "a") await app.providers.look(provider);
      }
      hold.mock.restore();
      app.runs.next();
      assert.equal(await pending, path ? "interrupted" : "completed");
      assert.deepEqual(sent, path ? [] : [{ by: "a", text: "queued" }]);
    });
  }

  for (const [failure, text] of [["session_lost before begin", "second"], ["session_lost after begin", "lost"], ["too_large", "overfull"]]) {
    for (const change of ["same", "same at b", "switch", "fixed marks", "unseen switch", "unavailable"]) {
      test(`${provider} retry after ${failure}, ${change}`, async t => {
        const { app, driver, person, ask, sent } = await start(t);
        const again = change.startsWith("same");
        const owner = change === "same at b" ? "b" : "a";
        person.id = owner;
        await app.providers.look(provider);
        assert.equal(await ask("first"), "completed");
        app.runs.closeWarm();
        if (owner === "b") {
          person.id = "a";
          await app.providers.look(provider);
          Object.assign(person, { id: "b", mark: 1 });
        }
        sent.length = 0;
        const open = driver.open.bind(driver);
        const before = failure === "session_lost before begin";
        const attempts = [];
        driver.open = async options => {
          const session = await open(options);
          attempts.push(Boolean(options.session));
          if (!options.session) return session;
          const original = session.ask.bind(session);
          session.ask = async (...args) => {
            const result = before ? { k: "failed", code: "session_lost" } : await original(...args);
            if (!again) person.id = "b";
            if (change === "unavailable") driver.whose = async () => ({ state: "error" });
            if (change === "fixed marks") await app.providers.look(provider);
            if (change === "switch" || again) person.mark += 1;
            return result;
          };
          return session;
        };
        assert.equal(await ask(text), again ? "completed" : "interrupted");
        assert.deepEqual(sent.map(one => one.by), [...(before ? [] : [owner]), ...(again ? [owner] : [])]);
        if (again) {
          assert.deepEqual(attempts, [true, false]);
          assert.ok(sent.at(-1).text.includes("first") && sent.at(-1).text.endsWith(text));
        }
      });
    }
  }

  for (const next of ["b", "a", "c"]) {
    test(`${provider} helper for b opens at ${next} after the program touches its files`, async t => {
      const { app, driver, person, ask, sent } = await start(t);
      Object.assign(person, { id: "b", mark: 1 });
      driver.before = () => {
        if (sent.length) person.id = next;
        person.mark += 1;
      };
      await ask('delegate [{"title":"Part","task":"do it"}]');
      await until(() => app.runs.idle);
      assert.deepEqual(sent.map(one => one.by), next === "b" ? ["b", "b"] : ["b"]);
    });
  }

  for (const [initial, next] of [["a", "a"], ["b", "b"], ["b", "c"], ["a", "b"]]) {
    test(`${provider} automatic continuation after a limit at ${initial}, now ${next}`, async t => {
      const { app, chat, driver, person, ask, sent } = await start(t);
      app.later.order(true, "en");
      if (initial === "b") Object.assign(person, { id: "b", mark: 1 });
      const open = driver.open.bind(driver);
      driver.open = async options => {
        const session = await open(options);
        const original = session.ask.bind(session);
        session.ask = async (...args) => {
          const result = await original(...args);
          if (initial === next) person.mark += 1;
          person.id = next;
          await app.providers.look(provider);
          return result;
        };
        return session;
      };
      assert.equal(await ask("refill 600"), "limit_reached");
      assert.deepEqual(sent.map(one => one.by), [initial]);
      assert.deepEqual(app.later.of(chat)?.who, next === initial ? { [provider]: initial } : undefined);
    });
  }
}
