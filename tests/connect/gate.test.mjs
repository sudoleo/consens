/** What is asked right before anything of an answer goes to a provider, and before what came back replaces it (connect/gate.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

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

test("what comes back does not replace the answer once somebody else is signed in", async (t) => {
  const all = await computer(t);
  const chat = await newChat(all.server);
  all.drivers.claude.mends = "pause";
  await all.server.ask("POST", "/agent", question(chat, "hi", wish()));
  await until(() => asks(all, "claude", "mend"));
  all.app.providers.who.claude = "another one";
  all.drivers.claude.mends = "";
  const { agent_review: review, assistant_response: text } = await settled(all, chat);
  assert.deepEqual([text, review.answer_version, review.audit.feedback.skipped], ["Hello from the fake plan.", 1, "unavailable"]);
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
