/** What is asked right before anything of an answer goes to a provider, and before what came back replaces it (connect/gate.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { FAKE_MARKS } from "./fake_driver.mjs";
import { ALL_CHECKS, computer, granted, newChat, question, sleep, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus";
const GPT = "plan:chatgpt:gpt-test";
const wish = (more = {}) => ({ check: { source: "other", model_id: GPT, depth: "work", findings_to_agent: true, ...more } });
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const FULL = [{ window: "five_hour", used: 1, resets_at: 1_900_000_000 }];

/** Holds back the next words to `driver`, whose program is open by then. Resolves to what lets them go out. */
function held(driver) {
  let open;
  driver.before = () => { driver.before = null; return new Promise((resolve) => { open = resolve; }); };
  return until(() => open);
}
const asks = ({ drivers }, provider, kind) => drivers[provider].log.filter((one) => one[kind]).length;
const settled = async ({ app, server }, chat) => {
  await until(() => app.runs.idle);
  return (await turnsOf(server, chat)).at(-1);
};

/** Another person signs in with ChatGPT. */
async function another({ app, drivers }) {
  const look = drivers.chatgpt.look.bind(drivers.chatgpt);
  await app.logout();
  drivers.chatgpt.look = async () => ({ ...await look(), account: "b…b@e…e.com", owner: "another one" });
  await app.providers.login();
  assert.equal(app.providers.who.chatgpt, "another one");
}

/** One answer in a folder of the person's. */
async function inFolder(t, words, more) {
  const made = await granted(t);
  const { server, browser, folder, app } = made;
  app.checks.room = async () => true;
  const chat = await newChat(server);
  const ask = () => browser.at(server, { id: folder, access: "folder" }).ask("POST", "/agent", question(chat, words, more));
  return { ...made, chat, ask };
}

/** Everything that can change while a program opens: `to` says it, `why` how the check and the mending end. */
const CHANGES = {
  "the right of the chat is lowered": { change: ({ server, chat }) => server.ask("PATCH", `/chats/${chat}/access`, { access: "own" }), check: "cancelled", mend: "stopped" },
  "the folder is another one": { change: ({ project }) => { fs.renameSync(project, `${project}-old`); fs.mkdirSync(project); }, check: "folder_gone", mend: "unavailable" },
  "the operator closes this depth": { change: ({ app }) => app.checks.welcome(ALL_CHECKS, []), check: "interrupted", mend: "unavailable" },
  "the operator closes the source": { change: ({ app }) => app.checks.welcome({ claude: ["same"] }, ["work", "along"]), check: "interrupted", mend: "unavailable" },
  "a window is full, and nobody refused yet": { change: ({ app }) => { for (const id of ["claude", "chatgpt"]) app.providers.report(id, FULL); }, check: "limit_reached", mend: "limit_reached" },
};

for (const [name, { change, check, mend }] of Object.entries(CHANGES)) {
  test(`before a check: ${name}`, async (t) => {
    const all = await inFolder(t, "command", wish());
    const ready = held(all.drivers.chatgpt);
    await all.ask();
    const open = await ready;
    await change(all);
    open();
    const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
    assert.deepEqual([asks(all, "chatgpt", "review"), asks(all, "claude", "mend"), text], [0, 0, "Hello from the fake plan."]);
    assert.equal(review.audit.reviewers[0].failure.code, check);
  });

  test(`before the mending: ${name}`, async (t) => {
    const all = await inFolder(t, "command", wish());
    const answered = all.ask();
    await until(() => all.drivers.chatgpt.log.length);
    const ready = held(all.drivers.claude);
    await answered;
    const open = await ready;
    await change(all);
    open();
    const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
    assert.deepEqual([asks(all, "claude", "mend"), text, review.status, review.audit.feedback.skipped], [0, "Hello from the fake plan.", "succeeded", mend]);
    assert.ok(review.audit.claims.length + review.audit.unplaced.length, "its marks stay");
  });

  test(`before a round: ${name}`, async (t) => {
    const all = await inFolder(t, "steps", wish({ depth: "along" }));
    all.drivers.claude.pace = 60;
    const ready = held(all.drivers.chatgpt);
    const answered = all.ask();
    const open = await ready;
    await change(all);
    open();
    await answered;
    await all.app.runs.of(all.chat)[0]?.finished;
    await until(() => all.app.runs.idle);
    assert.deepEqual([asks(all, "chatgpt", "review"), asks(all, "claude", "mend")], [0, 0]);
  });

  test(`before the last word: ${name}`, async (t) => {
    const all = await inFolder(t, "steps", wish({ depth: "along" }));
    Object.assign(all.drivers.claude, { pace: 60 });
    const answered = all.ask();
    await until(() => asks(all, "chatgpt", "review") === 1);
    const watch = await until(() => { const { watch: one } = all.app.runs.running.get(all.chat); return !one.busy && one; });
    // No round in between, so that the next words are the last ones.
    watch.rest(true);
    const ready = held(all.drivers.chatgpt);
    await answered;
    const open = await ready;
    await change(all);
    open();
    await settled(all, all.chat);
    assert.deepEqual([asks(all, "chatgpt", "review"), asks(all, "claude", "mend")], [1, 0]);
  });
}

test("a lowered right and another folder end a check and a mending that run already, at once", async (t) => {
  for (const name of ["the right of the chat is lowered", "the folder is another one"]) {
    for (const kind of ["review", "mend"]) {
      await t.test(`${kind}: ${name}`, async (t2) => {
        const all = await inFolder(t2, kind === "review" ? "command pause" : "command", wish());
        const provider = kind === "review" ? "chatgpt" : "claude";
        if (kind === "mend") all.drivers.claude.mends = "pause";
        await all.ask();
        await until(() => asks(all, provider, kind));
        await CHANGES[name].change(all);
        all.app.runs.enforce();
        const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
        assert.equal(text, "Hello from the fake plan.");
        assert.equal(kind === "review" ? review.audit.reviewers[0].failure.code : review.audit.feedback.skipped, CHANGES[name][kind === "review" ? "check" : "mend"]);
      });
    }
  }
});

test("a check on a click ends with the right it was asked under, and a chat that lost its folder can still be checked", async (t) => {
  const all = await inFolder(t, "pause command");
  await all.ask().catch(() => {});
  const [turn] = await turnsOf(all.server, all.chat);
  const click = (id) => all.server.ask("POST", `/agent/chats/${all.chat}/turns/${turn.id}/review`, { client_request_id: id, model_id: GPT, reasoning_effort: "default", findings_to_agent: true });
  const first = click("one");
  await until(() => asks(all, "chatgpt", "review"));
  await CHANGES["the right of the chat is lowered"].change(all);
  assert.equal((await first).frames.at(-1).data.code, "cancelled");
  const second = click("two");
  await until(() => asks(all, "chatgpt", "review") === 2);
  await all.server.ask("POST", `/agent/chats/${all.chat}/requests/two/stop`, {});
  await second;
});

test("nothing is mended by another account, nor with the session of the one before", async (t) => {
  const all = await computer(t);
  const { server, drivers } = all;
  const chat = await newChat(server);
  const ready = held(drivers.claude);
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: GPT, ...wish({ model_id: OPUS }) }));
  const open = await ready;
  await another(all);
  open();
  const { agent_review: review, assistant_response: text } = await settled(all, chat);
  assert.deepEqual([asks(all, "chatgpt", "mend"), drivers.chatgpt.log.length, text], [0, 1, "Hello from the fake plan."]);
  assert.deepEqual([review.status, review.audit.feedback.skipped, review.audit.claims.length], ["succeeded", "unavailable", 1]);
});

test("a check goes to the account it began with", async (t) => {
  const all = await computer(t);
  const { server, app, drivers } = all;
  app.checks.room = async () => true;
  Object.assign(drivers.claude, { pace: 60 });
  const chat = await newChat(server);
  const answered = server.ask("POST", "/agent", question(chat, "steps", wish({ depth: "along" })));
  await until(() => asks(all, "chatgpt", "review") === 1);
  const { watch } = app.runs.running.get(chat);
  await another(all);
  assert.equal(watch.session, null, "the program with the sign-in before is closed");
  await answered;
  const { agent_review: review } = await settled(all, chat);
  assert.deepEqual([asks(all, "chatgpt", "review"), review.status], [1, "failed"]);
});

test("what comes back replaces the answer also when somebody else is signed in by then: the right account made it", async (t) => {
  const all = await computer(t);
  const chat = await newChat(all.server);
  all.drivers.claude.mends = "pause";
  await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
  await until(() => asks(all, "claude", "mend"));
  const stream = all.app.runs.tasks.follow();
  t.after(() => stream.leave());
  await stream.next();
  all.app.providers.who.claude = "another one";
  all.drivers.claude.mends = "";
  const { agent_review: review, assistant_response: text } = await settled(all, chat);
  assert.deepEqual([text, review.answer_version, review.audit.feedback.skipped], ["Hello from the real plan.", 2, undefined]);
  assert.equal(all.app.store.get(chat).gist, text);
  const event = JSON.parse((await stream.next()).value.split("data: ")[1]);
  assert.equal(event.rows.find((row) => row.id === chat).gist, text);
});

test("what was stopped or taken away meanwhile does not replace the answer", async (t) => {
  for (const [change, skipped] of [
    [CHANGES["the folder is another one"].change, "unavailable"],
    [CHANGES["the operator closes the source"].change, "unavailable"],
    [({ app, chat }) => app.runs.stop(chat, app.runs.of(chat).find((run) => run.mending).request), "stopped"],
  ]) {
    const all = await inFolder(t, "command", wish());
    all.drivers.claude.mends = "pause";
    await all.ask();
    await until(() => asks(all, "claude", "mend"));
    await change(all);
    all.drivers.claude.mends = "";
    const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
    assert.deepEqual([text, review.audit.feedback.skipped], ["Hello from the fake plan.", skipped]);
  }
});

test("a mending may use up the plan and still counts", async (t) => {
  const all = await computer(t);
  const chat = await newChat(all.server);
  all.drivers.claude.mends = "pause";
  await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
  await until(() => asks(all, "claude", "mend"));
  all.app.providers.report("claude", FULL);
  all.drivers.claude.mends = "";
  assert.equal((await settled(all, chat)).assistant_response, "Hello from the real plan.");
});

test("a round that is being prepared does not go out after the Stop of the answer", async (t) => {
  const all = await inFolder(t, "steps", wish({ depth: "along" }));
  all.drivers.claude.pace = 60;
  const ready = held(all.drivers.chatgpt);
  const answered = all.ask();
  const open = await ready;
  const run = all.app.runs.running.get(all.chat);
  await all.server.ask("POST", `/agent/chats/${all.chat}/requests/${run.request}/stop`, {});
  await sleep(0);
  assert.equal(run.watch?.stopped ?? "over", "over");
  open();
  await answered;
  await until(() => all.app.runs.idle && all.app.runs.leaving.size === 0);
  assert.equal(asks(all, "chatgpt", "review"), 0);
});

test("a check at consens that was stopped is mended by nobody, also when its result still comes", async (t) => {
  const all = await computer(t);
  const { server } = all;
  const chat = await newChat(server);
  const { turn } = (await server.ask("POST", "/agent", question(chat, "hi", wish({ source: "consens", model_id: undefined, depth: undefined })))).frames.at(-1).data;
  const address = `/agent/chats/${chat}/turns/${turn.id}/review`;
  const { json: begun } = await server.ask("PATCH", address, { request_id: "check-1", findings_to_agent: true });
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/requests/check-1/stop`, {})).json.status, "not_running");
  const audit = {
    reviewers: [{ provider: "gemini", provider_label: "gemini", model: {}, status: "completed" }], unplaced: [],
    claims: [{ anchor: "Hello from the fake plan.", kind: "doubtful", sentence_id: 1, anchor_occurrence: 0, dissent: [{ model: "gemini", kind: "doubtful", note: "It is real.", mark: 1, target: "the fake plan." }] }],
  };
  const { json: { review } } = await server.ask("PATCH", address, { request_id: "check-1", review: { ...begun.review, status: "succeeded", audit } });
  assert.deepEqual([review.status, review.audit.claims.length, review.audit.feedback.status, review.audit.feedback.skipped], ["succeeded", 1, "done", "stopped"]);
  assert.equal((await settled(all, chat)).assistant_response, "Hello from the fake plan.");
  assert.equal(asks(all, "claude", "mend"), 0);
});

test("after a halt the work goes on with the account and the plan it began with", async (t) => {
  for (const [name, change, code] of [
    ["another account", ({ app }) => { app.providers.who.claude = "another one"; }, "interrupted"],
    ["a full window", ({ app }) => app.providers.report("claude", FULL), "limit_reached"],
  ]) {
    await t.test(name, async (t2) => {
      const all = await computer(t2);
      const { server, app, drivers } = all;
      app.checks.room = async () => true;
      Object.assign(drivers.claude, { pace: 60 });
      Object.assign(drivers.chatgpt, { pace: 20 });
      const chat = await newChat(server);
      const answered = server.ask("POST", "/agent", question(chat, "risky steps", wish({ depth: "along" })));
      const run = await until(() => app.runs.running.get(chat));
      const hold = await until(() => run.holds.hold);
      change(all);
      await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/hold`, { id: hold.id, action: "continue" });
      assert.equal((await answered).frames.at(-1).data.code, code);
      assert.equal(drivers.claude.log.length, 1);
      await until(() => app.runs.idle);
    });
  }
});

test("a helper that is stopped while the work stands still is over at once", async (t) => {
  const all = await computer(t);
  const { server, app, drivers } = all;
  app.checks.room = async () => true;
  Object.assign(drivers.claude, { pace: 60 });
  Object.assign(drivers.chatgpt, { pace: 15 });
  const chat = await newChat(server);
  const answered = server.ask("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "risky", task: "steps" }])}`, wish({ depth: "along" })));
  const run = await until(() => app.runs.running.get(chat));
  await until(() => run.holds.hold);
  const child = [...app.runs.running.values()].find((one) => one.parent);
  await until(() => child.entry.session.alive === false);
  await server.ask("POST", `/agent/chats/${child.chat}/requests/${child.request}/stop`, {});
  await until(() => !app.runs.running.has(child.chat), 2000);
  assert.ok(run.holds.hold, "the person still decides over the answer itself");
  await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/stop`, {});
  await answered;
  await until(() => app.runs.idle);
});

test("an answer that goes on from the overview is checked like any other", async (t) => {
  const all = await computer(t);
  const { server, app } = all;
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "command crash"));
  const [cut] = await turnsOf(server, chat);
  const { status } = await server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "click-1", turn: cut.id, question: "Go on.", ...wish() });
  assert.equal(status, 200);
  await until(() => app.runs.idle && asks(all, "chatgpt", "review"));
  const turn = await settled(all, chat);
  assert.deepEqual([turn.agent_review.status, turn.assistant_response], ["succeeded", "Hello from the real plan."]);
});

test("a reviewer that died between two rounds leaves nothing behind", async (t) => {
  const all = await computer(t);
  const { server, app, drivers } = all;
  app.checks.room = async () => true;
  Object.assign(drivers.claude, { pace: 45 });
  const chat = await newChat(server);
  const answered = server.ask("POST", "/agent", question(chat, "steps", wish({ depth: "along" })));
  const watch = await until(() => { const { watch: one } = app.runs.running.get(chat) || {}; return one?.session?.alive && !one.busy && one; });
  const dead = watch.session;
  const { workspace } = drivers.chatgpt.log[0];
  Object.defineProperty(dead, "alive", { get: () => false });
  await answered;
  await until(() => app.runs.idle);
  await until(() => app.runs.leaving.size === 0, 2000);
  assert.ok(!fs.existsSync(workspace));
  const next = drivers.chatgpt.log[1];
  assert.ok(next && JSON.parse(next.text).question, "the next one is told everything from the start");
});

test("a mending that cannot even begin leaves nothing behind", async (t) => {
  const all = await computer(t);
  const { server, app, drivers, home } = all;
  const chat = await newChat(server);
  const ready = held(drivers.chatgpt);
  await server.ask("POST", "/agent", question(chat, "hi", wish()));
  const open = await ready;
  const file = path.join(home, "a file");
  fs.writeFileSync(file, "");
  app.runs.tmp = () => file;
  open();
  const { agent_review: review } = await settled(all, chat);
  await until(() => app.runs.leaving.size === 0, 2000);
  assert.equal(review.audit.feedback.skipped, "failed");
});

// --- Who is signed in, right before something goes out ----------------------

/** Somebody signs in in a terminal: only the marks tell, until this program looks. `person.id` is who it is, `person.away` that nobody can say. */
async function inTerminal({ app, drivers }, provider) {
  const driver = drivers[provider];
  const person = { id: "a", mark: 0, looks: 0 };
  driver.marks = () => `${person.id} ${person.mark}`;
  driver.whose = driver.look = async () => {
    person.looks += 1;
    if (person.away) throw new Error("offline");
    return { ...await Object.getPrototypeOf(driver).look.call(driver), owner: person.id };
  };
  await app.providers.look(provider);
  person.looks = 0;
  return person;
}

const SIGN_INS = {
  "somebody else": { change: (person) => { person.id = "b"; }, goes: false },
  "nobody can say who": { change: (person) => { person.mark += 1; person.away = true; }, goes: false },
  "the same person, only the marks moved": { change: (person) => { person.mark += 1; }, goes: true },
  "nothing": { change: () => {}, goes: true, looks: 1 },
};
for (const [name, { change, goes, looks }] of Object.entries(SIGN_INS)) {
  test(`signed in in a terminal while a check runs, ${name}: the mending`, async (t) => {
    const all = await computer(t);
    const chat = await newChat(all.server);
    const person = await inTerminal(all, "claude");
    const ready = held(all.drivers.chatgpt);
    await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
    const open = await ready;
    person.looks = 0;
    change(person);
    open();
    const { agent_review: review, assistant_response: text } = await settled(all, chat);
    assert.deepEqual([asks(all, "claude", "mend"), text, review.audit.feedback.skipped], goes ? [1, "Hello from the real plan.", undefined] : [0, "Hello from the fake plan.", "unavailable"]);
    if (looks !== undefined) assert.equal(person.looks, looks);
  });

  test(`signed in in a terminal while the program opens, ${name}: a check, a round and the last word`, async (t) => {
    for (const [depth, before] of [["work", 0], ["along", 0], ["along", 1]]) {
      const all = await inFolder(t, "steps", wish({ depth }));
      all.drivers.claude.pace = 60;
      const person = await inTerminal(all, "chatgpt");
      let ready = before ? null : held(all.drivers.chatgpt);
      const answered = all.ask();
      if (before) {
        await until(() => asks(all, "chatgpt", "review") === before);
        const watch = await until(() => { const { watch: one } = all.app.runs.running.get(all.chat); return !one.busy && one; });
        watch.rest(true);
        ready = held(all.drivers.chatgpt);
      }
      const open = await ready;
      change(person);
      open();
      await answered;
      await settled(all, all.chat);
      if (goes) assert.ok(asks(all, "chatgpt", "review") > before, depth);
      else assert.equal(asks(all, "chatgpt", "review"), before, depth);
    }
  });
}

test("a program that keeps touching the marks keeps nobody from being checked and mended", async (t) => {
  const all = await inFolder(t, "steps", wish({ depth: "along" }));
  const [writer, reader] = [await inTerminal(all, "claude"), await inTerminal(all, "chatgpt")];
  // As Claude Code does while it works, faster than the pause between two questions.
  const works = setInterval(() => { for (const person of [writer, reader]) person.mark += 1; }, 40);
  t.after(() => clearInterval(works));
  await all.ask();
  const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
  assert.deepEqual([asks(all, "chatgpt", "review"), asks(all, "claude", "mend"), text, review.status], [2, 1, "Hello from the real plan.", "succeeded"]);
});

test("whoever signs in while somebody is still being asked gets nothing of the answer", async (t) => {
  // `turns` is the question in whose course it happens; every one before it was disturbed as well.
  for (const turns of [1, 2, 3]) {
    const all = await computer(t);
    const chat = await newChat(all.server);
    const person = await inTerminal(all, "claude");
    const ready = held(all.drivers.chatgpt);
    await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
    const open = await ready;
    const { whose } = all.drivers.claude;
    let asked = 0;
    all.drivers.claude.whose = async () => {
      const said = await whose();
      asked += 1;
      if (asked === turns) person.id = "b";
      if (asked <= turns) person.mark += 1;
      return said;
    };
    person.mark += 1;
    open();
    const { agent_review: review } = await settled(all, chat);
    assert.deepEqual([asks(all, "claude", "mend"), review.audit.feedback.skipped, all.app.providers.account("claude")], [0, "unavailable", "b"]);
  }
});

test("where no question about who it is finds a quiet moment, nothing goes out by itself", async (t) => {
  const all = await computer(t);
  const chat = await newChat(all.server);
  const person = await inTerminal(all, "claude");
  const ready = held(all.drivers.chatgpt);
  await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
  const open = await ready;
  const { whose } = all.drivers.claude;
  all.drivers.claude.whose = async () => { const said = await whose(); person.mark += 1; return said; };
  person.mark += 1;
  person.looks = 0;
  open();
  const { agent_review: review } = await settled(all, chat);
  assert.deepEqual([asks(all, "claude", "mend"), review.audit.feedback.skipped, person.looks], [0, "unavailable", 4]);
});

test("a look that failed in the background keeps nothing from being mended: it is asked once more before", async (t) => {
  const all = await computer(t);
  const chat = await newChat(all.server);
  const person = await inTerminal(all, "claude");
  const ready = held(all.drivers.chatgpt);
  await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
  const open = await ready;
  Object.assign(person, { mark: 1, away: true });
  await all.app.providers.refresh("claude");
  assert.equal(all.app.providers.account("claude"), "?");
  person.away = false;
  open();
  assert.equal((await settled(all, chat)).assistant_response, "Hello from the real plan.");
});

test("a Stop counts at once, also while it is still asked who is signed in, and then no program is opened", async (t) => {
  for (const [provider, kind] of [["chatgpt", "check"], ["claude", "answer"]]) {
    const all = await computer(t);
    const { server, app, drivers } = all;
    const chat = await newChat(server);
    const person = await inTerminal(all, provider);
    const { whose, open } = drivers[provider];
    let opened = 0;
    drivers[provider].open = (options) => { opened += 1; return open.call(drivers[provider], options); };
    let answer;
    // The message finds no quiet moment to learn it before the check has to ask as well.
    let restless = kind === "check" ? 4 : 0;
    drivers[provider].whose = async () => {
      if (restless) { restless -= 1; person.mark += 1; } else await new Promise((resolve) => { answer = resolve; });
      return whose();
    };
    person.mark += 1;
    const sent = question(chat, "hi", kind === "check" ? wish({ depth: "answer" }) : {});
    const asked = server.ask("POST", "/agent", sent);
    await until(() => answer);
    if (kind === "check") await asked;
    const request = app.runs.of(chat)[0]?.request || sent.client_request_id;
    await server.ask("POST", `/agent/chats/${chat}/requests/${request}/stop`, {});
    await until(() => app.runs.idle);
    answer();
    await sleep(20);
    assert.deepEqual([opened, drivers[provider].log.length], [0, 0], kind);
    await asked;
  }
});

test("a round is not begun once the answer was stopped, however long it takes to know who is signed in", async (t) => {
  const all = await inFolder(t, "steps", wish({ depth: "along" }));
  const { app, server, drivers: { chatgpt, claude } } = all;
  claude.pace = 60;
  let answer;
  app.checks.room = () => new Promise((resolve) => { answer = () => resolve(true); });
  let opened = 0;
  const { open } = chatgpt;
  chatgpt.open = (options) => { opened += 1; return open.call(chatgpt, options); };
  const asked = all.ask();
  await until(() => answer);
  await server.ask("POST", `/agent/chats/${all.chat}/requests/${app.runs.running.get(all.chat).request}/stop`, {});
  answer();
  await asked;
  await until(() => app.runs.idle);
  await sleep(20);
  assert.equal(opened, 0);
});

test("a click asks whoever is signed in then, also where somebody else wrote the answer, and that one does not mend it", async (t) => {
  const all = await computer(t);
  const { server, drivers: { claude } } = all;
  const chat = await newChat(server);
  const person = await inTerminal(all, "claude");
  const { turn } = (await server.ask("POST", "/agent", question(chat, "hi"))).frames.at(-1).data;
  person.id = "b";
  await all.app.providers.refresh("claude");
  await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/review`, { client_request_id: "click-1", model_id: OPUS, reasoning_effort: "default", findings_to_agent: true });
  const { agent_review: review } = await settled(all, chat);
  assert.deepEqual([asks(all, "claude", "review"), asks(all, "claude", "mend"), review.status, claude.log.length], [1, 0, "succeeded", 2]);
});

test("a terminal sign-in during opening interrupts the question until the person sends a new one", async (t) => {
  const all = await computer(t);
  const { server, drivers: { claude }, app } = all;
  const chat = await newChat(server);
  const person = await inTerminal(all, "claude");
  const say = async (text) => { await server.ask("POST", "/agent", question(chat, text)); return claude.log.at(-1); };
  const first = await say("first");
  assert.equal((await say("second")).id, first.id);
  person.id = "b";
  await app.providers.refresh("claude");
  const third = await say("third");
  assert.deepEqual([third.session, third.text.includes("first"), app.store.get(chat).sessions.claude.who], ["", true, "b"]);
  // While its program opens, which is another moment.
  app.runs.closeWarm();
  const ready = held(claude);
  const asking = server.ask("POST", "/agent", question(chat, "fourth"));
  const open = await ready;
  person.id = "a";
  open();
  assert.equal((await asking).frames.at(-1).data.code, "interrupted");
  assert.equal(claude.log.length, 3);
  const retry = await say("new question");
  assert.equal(claude.log.length, 4);
  assert.deepEqual([retry.session, retry.text.includes("third"), app.store.get(chat).sessions.claude.who], ["", true, "a"]);
  assert.match(retry.text, /new question$/);
  assert.doesNotMatch(retry.text, /fourth/);
  // Nobody can say who it is: the answer comes, but in no session of anybody's.
  Object.assign(person, { mark: 1, away: true });
  assert.equal((await say("fifth")).session, "");
  Object.assign(person, { mark: 2, away: false });
  assert.equal((await say("sixth")).session, "");
});

// --- The limit ---------------------------------------------------------------

test("a refusal with a time counts until then, also while a look at the plan fails, and not any longer", async (t) => {
  const all = await computer(t);
  const { server, app, drivers } = all;
  const chat = await newChat(server);
  const ready = held(drivers.chatgpt);
  await server.ask("POST", "/agent", question(chat, "hi", wish()));
  const open = await ready;
  app.providers.outcome("claude", { k: "failed", code: "limit_reached", resets_at: 1_900_000_000 });
  drivers.claude.look = async () => { throw new Error("offline"); };
  await app.providers.look("claude");
  assert.equal(app.providers.states.claude.state, "error");
  open();
  const { agent_review: review } = await settled(all, chat);
  assert.deepEqual([asks(all, "claude", "mend"), review.audit.feedback.skipped], [0, "limit_reached"]);
  app.providers.freeAt.claude = Date.now() - 1;
  assert.equal(app.providers.usedUp("claude"), false);
});

// --- consens' models ask the same question -----------------------------------

const AT_CONSENS = { source: "consens", model_id: undefined, depth: undefined };
const FOUND = {
  reviewers: [{ provider: "gemini", provider_label: "gemini", model: {}, status: "completed" }], unplaced: [],
  claims: [{ anchor: "Hello from the fake plan.", kind: "doubtful", sentence_id: 1, anchor_occurrence: 0, dissent: [{ model: "gemini", kind: "doubtful", note: "It is real.", mark: 1, target: "the fake plan." }] }],
};

/** An answer in the person's folder that consens is to check. `begin` is what the page does then, `finish` that it brings the result back. */
async function atConsens(t) {
  const all = await inFolder(t, "command hi", wish(AT_CONSENS));
  const { turn } = (await all.ask()).frames.at(-1).data;
  await until(() => all.app.runs.idle);
  const address = `/agent/chats/${all.chat}/turns/${turn.id}/review`;
  let begun;
  const begin = async (more = { automatic: true }) => {
    const answer = await all.browser.send(all.server, `PATCH ${address}`, { request_id: "check-1", findings_to_agent: true, ...more });
    if (answer.status === 200) begun = answer;
    return answer;
  };
  const finish = async (more = {}, audit = FOUND) => { await all.browser.send(all.server, `PATCH ${address}`, { request_id: "check-1", review: { ...begun.json.review, status: "succeeded", audit }, ...more }); return settled(all, all.chat); };
  return { ...all, turn, begin, finish };
}

for (const name of ["the right of the chat is lowered", "the folder is another one", "the operator closes the source"]) {
  const { change } = CHANGES[name];
  test(`before consens gets anything: ${name}`, async (t) => {
    const all = await atConsens(t);
    await change(all);
    for (const more of [{ automatic: true }, {}]) {
      const { status, json } = await all.begin(more);
      assert.deepEqual([status, json.code, json.request], [409, "cancelled", undefined]);
    }
    assert.equal((await turnsOf(all.server, all.chat))[0].agent_review, undefined, "nothing began, so nothing is written down");
    // A click of the person's takes the words alone, with what the chat may do now.
    const { status, json } = await all.begin({ automatic: false });
    assert.deepEqual([status, json.request.answer], [200, "Hello from the fake plan."]);
  });

  test(`while the check is at consens: ${name}, and is given back before the result comes`, async (t) => {
    const all = await atConsens(t);
    assert.ok((await all.begin()).json.request);
    await change(all);
    all.app.runs.enforce();
    all.app.checks.welcome(ALL_CHECKS, ["work", "along"]);
    if (fs.existsSync(`${all.project}-old`)) {
      fs.rmdirSync(all.project);
      fs.renameSync(`${all.project}-old`, all.project);
    }
    all.app.store.save({ ...all.app.store.get(all.chat), project: all.app.store.findTurn(all.chat, all.turn.id).agent_settings.project });
    assert.equal((await all.begin()).status, 409, "asked for once more it hands out nothing either");
    const { assistant_response: text, agent_review: review } = await all.finish();
    assert.deepEqual([asks(all, "claude", "mend"), text, review.status, review.audit.claims.length], [0, "Hello from the fake plan.", "succeeded", 1]);
    assert.ok(["stopped", "unavailable"].includes(review.audit.feedback.skipped));
  });
}

test("a source that is closed ends the mending of a check that began by itself, not one of a click", async (t) => {
  for (const [automatic, mended] of [[true, 0], [false, 1]]) {
    const all = await atConsens(t);
    await all.begin({ automatic });
    all.app.checks.welcome({ claude: ["other"] }, ["work"]);
    await all.finish();
    assert.equal(asks(all, "claude", "mend"), mended);
    const next = await atConsens(t);
    await next.begin({ automatic });
    const ready = held(next.drivers.claude);
    const over = next.finish();
    const open = await ready;
    next.app.checks.welcome({ claude: ["other"] }, ["work"]);
    open();
    await over;
    assert.equal(asks(next, "claude", "mend"), mended, "also while its program opens");
  }
});

test("a check at consens that nobody disturbs is mended like any other", async (t) => {
  const all = await atConsens(t);
  assert.equal((await all.begin()).json.request.answer, "Hello from the fake plan.");
  assert.equal((await all.finish()).assistant_response, "Hello from the real plan.");
});

test("the source a reviewer names reaches the author without what signs in there, from a plan as from consens", async (t) => {
  const keyed = "https://example.org/study?sig=sample1234567890";
  const kept = FAKE_MARKS[0].source;
  t.after(() => { FAKE_MARKS[0].source = kept; });
  FAKE_MARKS[0].source = keyed;
  const one = await computer(t);
  const chat = await newChat(one.server);
  await one.server.ask("POST", "/agent", question(chat, "hi", wish()));
  await settled(one, chat);
  const other = await atConsens(t);
  await other.begin();
  await other.finish({}, { ...FOUND, claims: [{ ...FOUND.claims[0], dissent: [{ ...FOUND.claims[0].dissent[0], source: keyed }] }] });
  for (const { drivers } of [one, other]) {
    const { text } = drivers.claude.log.find(({ mend }) => mend);
    assert.deepEqual([text.includes("https://example.org/study?sig=[removed]"), text.includes("sample1234567890")], [true, false]);
  }
});

test("the Stop also counts when it comes with the result", async (t) => {
  const all = await atConsens(t);
  await all.begin();
  const { assistant_response: text, agent_review: review } = await all.finish({ stopped: true });
  assert.deepEqual([asks(all, "claude", "mend"), text, review.audit.feedback.skipped], [0, "Hello from the fake plan.", "stopped"]);
});

// --- One of several answers ---------------------------------------------------

/** Two answers in the person's folder, each in a copy of its own. The first one is taken, and `check` is what is wished for it. */
async function several(t, check) {
  const all = await granted(t);
  const { app, browser, folder } = all;
  app.checks.room = async () => true;
  const server = browser.at(all.server, { id: folder, access: "folder" });
  const chat = await newChat(server);
  const models = [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" }));
  const { turn } = (await server.ask("POST", "/agent", question(chat, "command", { models }))).frames.at(-1).data;
  const { id: answer } = turn.agent_activity.find((item) => item.name === "ask_several").helpers[0];
  const { folder: copy } = app.store.get(answer);
  assert.notEqual(copy, all.project);
  const pick = () => server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer, checks: { claude: check } });
  return { ...all, chat, turn, pick, exchange: () => { fs.renameSync(copy, `${copy}-old`); fs.mkdirSync(copy); } };
}

for (const depth of ["answer", "work"]) {
  test(`of several answers the copy of the taken one has to be the very same (${depth})`, async (t) => {
    for (const exchanged of [false, true]) {
      const all = await several(t, wish({ depth }).check);
      const ready = held(all.drivers.chatgpt);
      assert.equal((await all.pick()).status, 200);
      const open = await ready;
      if (exchanged) all.exchange();
      open();
      const { agent_review: review, assistant_response: text } = await settled(all, all.chat);
      assert.deepEqual([asks(all, "chatgpt", "review"), text], exchanged ? [0, "Hello from the fake plan."] : [1, "Hello from the real plan."]);
      if (exchanged) assert.equal(review.audit.reviewers[0].failure.code, "folder_gone");
    }
  });
}

test("of several answers the taken one is checked by its own plan only as long as whoever wrote it is signed in", async (t) => {
  for (const changed of [false, true]) {
    const all = await granted(t);
    const { app, server, drivers } = all;
    const person = await inTerminal(all, "claude");
    const chat = await newChat(server);
    const models = [OPUS, GPT].map((model_id) => ({ model_id, reasoning_effort: "default" }));
    const { turn } = (await server.ask("POST", "/agent", question(chat, "hi", { models }))).frames.at(-1).data;
    const { id: answer } = turn.agent_activity.find((item) => item.name === "ask_several").helpers[0];
    await until(() => app.runs.idle);
    if (changed) person.id = "b";
    await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer, checks: { claude: wish({ source: "same", model_id: OPUS }).check } });
    await settled(all, chat);
    assert.equal(asks({ drivers }, "claude", "review"), changed ? 0 : 1);
  }
});

test("of several answers the taken one goes to consens only from the copy it was made in", async (t) => {
  for (const exchanged of [false, true]) {
    const all = await several(t, wish(AT_CONSENS).check);
    await all.pick();
    if (exchanged) all.exchange();
    const { status } = await all.server.ask("PATCH", `/agent/chats/${all.chat}/turns/${all.turn.id}/review`, { request_id: "check-1", automatic: true });
    assert.equal(status, exchanged ? 409 : 200);
  }
});
