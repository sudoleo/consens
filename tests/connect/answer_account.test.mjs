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
    const reply = await server.ask("POST", "/agent", question(chat, text, { model_id, ...more }));
    const data = reply.frames.at(-1)?.data || reply.json;
    return data.code || data.turn?.status;
  };
  return { app, server, chat, driver, person, ask, sent };
}

const comparison = (...ids) => ({ models: ids.map(model_id => ({ model_id, reasoning_effort: "default" })) });

for (const missing of [false, true]) {
  test(`an unsent comparison stays out of the next account's history when ${missing ? "one folder failed and one model was blocked" : "both models were blocked"}`, async t => {
    const opus = "plan:claude:opus", sonnet = "plan:claude:sonnet";
    const { app, chat, driver, person, ask, sent } = await setup(t, "claude", opus);
    if (missing) app.runs.several.copy = async one => one.wanted.modelId === opus ? "folder_gone" : "";
    driver.before = () => { person.id = "b"; };
    assert.equal(await ask("private comparison", comparison(opus, sonnet)), missing ? "folder_gone" : "interrupted");
    await until(() => app.runs.idle);
    assert.equal(person.id, "b");
    assert.deepEqual(sent, []);
    driver.before = null;
    await app.providers.look("claude");
    assert.equal(await ask("next at b"), "completed");
    assert.deepEqual(sent, [{ by: "b", text: "next at b" }]);
    assert.equal(app.store.turn(chat, 1).withheld, true);
  });
}

for (const [text, status] of [["comparison", "completed"], ["comparison signedout", "interrupted"]]) {
  test(`a blocked model does not hide a comparison another received (${status})`, async t => {
    const opus = "plan:claude:opus";
    const { app, chat, driver, person, ask, sent } = await setup(t, "claude", opus);
    driver.before = () => { person.id = "b"; };
    assert.equal(await ask(text, comparison(opus, "plan:chatgpt:gpt-test")), status);
    await until(() => app.runs.idle);
    assert.deepEqual(sent, []);
    assert.deepEqual(app.runs.drivers.chatgpt.log.map(one => one.text), [text]);
    assert.equal(app.store.turn(chat, 1).withheld, undefined);
    driver.before = null;
    await app.providers.look("claude");
    assert.equal(await ask("next at b"), "completed");
    assert.equal(sent.at(-1).by, "b");
    assert.ok(sent.at(-1).text.includes(`Person: ${text}`));
  });
}

for (const [provider, model] of [["claude", "plan:claude:opus"], ["chatgpt", "plan:chatgpt:gpt-test"]]) {
  const start = t => setup(t, provider, model);
  // For Claude the page names the account it shows, so a message only leaves once it shows the one that is there.
  const switched = async (app, person, id) => {
    Object.assign(person, { id, mark: 1 });
    if (provider === "claude") await app.providers.look(provider);
  };

  for (const kind of ["review", "naming", "suggesting", "shorten"]) {
    test(`${provider} checks the account at handoff for ${kind} even with unchanged marks`, async t => {
      const room = async () => true;
      const options = ["naming", "suggesting"].includes(kind) ? { [kind]: { room } } : {};
      const { app, server, chat, driver, person, ask, sent } = await setup(t, provider, model, options);
      const open = driver.open.bind(driver);
      driver.open = async given => {
        if (given.review || given.shorten) person.id = "b";
        return open(given);
      };
      const check = kind === "review" ? { source: "same", model_id: model, depth: "answer" } : null;
      assert.equal(await ask("full", { check, suggest_next: kind === "suggesting" }), "completed");
      if (kind === "shorten") {
        const reply = await server.ask("POST", `/agent/chats/${chat}/shorten`, { client_request_id: "shorten-1" });
        assert.equal(reply.frames.at(-1).data.code, "interrupted");
      }
      await until(() => app.runs.idle);
      if (options[kind]) await app.runs[kind].line;
      assert.equal(person.id, "b", "the second program opened");
      assert.deepEqual(sent, [{ by: "a", text: "full" }]);
      assert.deepEqual([driver.named.length, driver.predicted.length], [0, 0]);
    });
  }

  for (const next of ["a", "b"]) {
    test(`${provider} rechecks ${next} when a status refresh overtakes the handoff`, async t => {
      const { app, driver, person, ask, sent } = await start(t);
      const { look, whose } = driver;
      const held = Promise.withResolvers(), retried = Promise.withResolvers();
      let refresh;
      driver.look = async () => {
        const status = await look();
        await held.promise;
        return status;
      };
      driver.whose = async () => {
        const status = await whose();
        if (!refresh) {
          person.id = next;
          refresh = app.providers.refresh(provider);
        } else retried.resolve();
        return status;
      };
      const reply = ask("submitted at a");
      // The full status includes the model list and can take longer than the question.
      await Promise.race([reply, retried.promise]);
      held.resolve();
      await refresh;
      assert.equal(await reply, next === "a" ? "completed" : "interrupted");
      assert.deepEqual(sent, next === "a" ? [{ by: "a", text: "submitted at a" }] : []);
      assert.equal(app.providers.account(provider), next);
    });
  }

  test(`${provider} cannot confirm a failed handoff with an older status that finishes late`, async t => {
    const { app, driver, person, ask, sent } = await start(t);
    const held = Promise.withResolvers();
    const status = await driver.look();
    driver.look = () => held.promise;
    const refresh = app.providers.refresh(provider);
    person.id = "b";
    driver.whose = async () => {
      held.resolve(status);
      await refresh;
      return { state: "error" };
    };
    assert.equal(await ask("private question"), "interrupted");
    assert.deepEqual(sent, []);
  });

  for (const next of ["a", "b"]) {
    test(`${provider} keeps the interruption notice at ${next} across a withheld continuation`, async t => {
      const { app, chat, driver, person, ask, sent } = await start(t);
      assert.equal(await ask("command crash"), "provider_error");
      driver.before = () => { person.id = "b"; };
      assert.equal(await ask("private continuation", { resume: true, turn: app.store.turn(chat, 1).id }), "interrupted");
      assert.equal(app.store.turn(chat, 2).withheld, true);
      driver.before = null;
      person.id = next;
      await app.providers.look(provider);
      assert.equal(await ask("continue now"), "completed");
      assert.deepEqual(sent.map(one => one.by), ["a", next]);
      const { text } = sent.at(-1);
      assert.doesNotMatch(text, /private continuation/);
      assert.match(text, /<answer_cut_off>[^]*<\/answer_cut_off>\n\ncontinue now$/);
      assert.match(text, next === "a" ? /It was the answer to: command crash/ : /Person: command crash/);
    });
  }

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
    assert.equal(await pending, provider === "claude" ? "claude_account_changed" : "interrupted");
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
      if (initial === "b") await switched(app, person, initial);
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
          await switched(app, person, "b");
        }
        sent.length = 0;
        const open = driver.open.bind(driver);
        const before = failure === "session_lost before begin";
        const after = failure === "session_lost after begin";
        const attempts = [];
        driver.open = async options => {
          const session = await open(options);
          attempts.push(Boolean(options.session));
          if (!options.session) return session;
          const original = session.ask.bind(session);
          session.ask = async (...args) => {
            if (after) {
              assert.equal(await args[2].begin(), null);
              driver.log.push({ text: args[0] });
            }
            const result = before || after ? { k: "failed", code: "session_lost" } : await original(...args);
            if (!again) person.id = "b";
            if (change === "unavailable") driver.whose = async () => ({ state: "error" });
            if (change === "fixed marks") await app.providers.look(provider);
            if (change === "switch" || again) person.mark += 1;
            return result;
          };
          return session;
        };
        if (after) {
          assert.equal(await ask(text), "session_uncertain");
          assert.deepEqual(sent.map(one => one.by), [owner]);
          assert.deepEqual(attempts, [true]);
          return;
        }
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
      await switched(app, person, "b");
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
      if (initial === "b") await switched(app, person, "b");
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
      const accounts = Object.fromEntries(app.providers.ids.filter(id => app.providers.allowed.includes(id)
        && app.providers.states[id].state === "ready").map(id => [id, app.providers.account(id)]));
      assert.equal(await ask("refill 600"), "limit_reached");
      assert.deepEqual(sent.map(one => one.by), [initial]);
      assert.deepEqual(app.later.of(chat)?.who, next === initial ? { ...accounts, [provider]: initial } : undefined);
    });
  }
}
