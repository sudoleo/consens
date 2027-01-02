/** An answer that was cut off goes on when the person says so: in the provider's own record, with its helpers, and never by itself. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { publicTurn, turnId as turnIdOf } from "../../connect/frames.mjs";
import { computer, frames, granted, newChat, question, sleep, until } from "./helpers.mjs";

const GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
/** The page names the answer it lets go on. */
const goOn = async (server, chat, text, more = {}) => server.ask("POST", "/agent", question(chat, text, { resume: true, turn: (await turnsOf(server, chat)).at(-1).id, ...more }));
const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...(typeof task === "string" ? { task } : task) })))}`;
const entries = (turn) => turn.agent_activity.filter((item) => item.name === "delegate");
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.name === "delegate")?.data;

/** As if the power went, just after everything was written down (that is every two seconds): the disk stays as it is this moment, and the program that comes next finds just that. */
async function powerCut(server, { app, home }, atBoundary) {
  const kept = path.join(home, "kept");
  const save = () => fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
  if (atBoundary) atBoundary(save);
  else {
    for (const run of app.runs.running.values()) app.runs.saveNow(run);
    save();
  }
  await app.stop();
  fs.rmSync(path.join(home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(home, "accounts"));
  return { server, home };
}

test("after a power cut one word lets it go on in the provider's own record", async (t) => {
  const one = await computer(t);
  const { server } = one;
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, "command and slow"));
  await until(() => cut.text().includes("event: delta"));
  const next = await computer(t, await powerCut(server, one));
  const [turn] = await turnsOf(server, chat);
  assert.deepEqual([turn.agent_failure.code, turn.agent_failure.resumable], ["interrupted", true]);
  await sleep(50);
  assert.equal(next.drivers.claude.log.length, 0, "nothing goes on by itself");

  const { data } = last(await goOn(server, chat, "Go on."));
  assert.equal(data.turn.status, "completed");
  const [asked] = next.drivers.claude.log;
  assert.equal(asked.session, one.drivers.claude.log[0].id);
  assert.match(asked.text, /^<answer_cut_off>\nThe answer before this message ended early at .*: The computer stopped while this answer was running\.\nIt was the answer to: command and slow\nThe person has this much of its text and keeps it\. What is written now stands below it:\nHello[ \d]*\n<\/answer_cut_off>\n\nGo on\.$/);
  await server.ask("POST", "/agent", question(chat, "and now?"));
  assert.equal(next.drivers.claude.log[1].text, "and now?", "said once");
});

for (const model_id of ["plan:claude:opus", GPT]) {
  test(`${model_id}: a power cut and a missing provider record need one click, a Stop stays final`, async (t) => {
    const one = await computer(t);
    const { server } = one;
    const chat = await newChat(server);
    const stopped = await newChat(server);
    for (const id of [stopped, chat]) {
      const body = question(id, "command slow", { model_id });
      const answer = server.request("POST", "/agent", body);
      await until(() => answer.text().includes("event: delta"));
      if (id === stopped) {
        one.app.runs.stop(id, body.client_request_id);
        await answer.finish();
      }
    }
    const next = await computer(t, await powerCut(server, one));
    const driver = next.drivers[model_id === GPT ? "chatgpt" : "claude"];
    assert.equal((await goOn(server, stopped, "Continue.", { model_id })).json.code, "not_resumable");
    assert.equal(driver.log.length, 0);
    const [turn] = await turnsOf(server, chat);
    assert.equal(turn.agent_failure.code, "interrupted");
    const click = () => server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "resume-once", turn: turn.id, question: "lost" });
    assert.deepEqual((await Promise.all([click(), click()])).map(({ status }) => status), [200, 200]);
    await until(() => next.app.runs.idle);
    const [refused, fresh] = driver.log;
    assert.equal(driver.log.length, 2);
    assert.ok(refused.session);
    assert.equal(fresh.session, "");
    assert.match(fresh.text, /Person: command slow[^]*Hello[^]*<answer_cut_off>[^]*python3 sum.py[^]*<\/answer_cut_off>\n\nlost$/);
    assert.equal((await turnsOf(server, chat)).length, 2);
  });
}

test("a step that was at work is named, and another provider hears everything", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "command slow"));
  await until(() => answer.text().includes("Hello"));
  const run = app.runs.running.get(chat);
  run.writer.tool({ id: "x", name: "command", state: "running", command: "npm run   build" });
  app.runs.stop(chat, run.request, "provider_error");
  await answer.finish();
  const at = (log) => log.at(-1).text;
  await goOn(server, chat, "limit");
  assert.match(at(drivers.claude.log), /At work at that moment:\n- vm_exec: npm run build \(cut off, may have taken effect\)\nThe person has this much of its text/);
  // The second one failed before it did anything, but what it was to go on with is still there.
  assert.equal((await turnsOf(server, chat))[1].agent_failure.resumable, true);
  await goOn(server, chat, "Go on.", { model_id: GPT });
  assert.match(at(drivers.chatgpt.log), /^<earlier_in_this_chat>\nPerson: command slow\n\nAnswer \(Claude Opus\): Hello/);
  // Whoever finds that block in a question knows what it is.
  assert.match(drivers.chatgpt.log.at(-1).instructions, /stands in <earlier_in_this_chat> before the person's message\. The app wrote it there/);
});

test("the overview lets it go on with the model it had, once per click", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow", { model_id: GPT, reasoning_effort: "low" }));
  await until(() => answer.text().includes("event: delta"));
  const page = server.request("GET", "/tasks");
  app.runs.stop(chat, app.runs.running.get(chat).request, "device_offline");
  await answer.finish();
  const task = () => frames(page.text()).flatMap((frame) => frame.data.tasks || []).findLast((one) => one.id === chat);
  await until(() => task()?.state === "failed");
  assert.equal(task().resumable, true);
  const click = () => server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "click-1", turn: task().turn, question: "Weiter." });
  assert.deepEqual((await click()).json, { status: "success" });
  assert.equal((await click()).status, 200);
  await until(() => app.runs.idle);
  assert.equal(drivers.chatgpt.log.length, 2);
  assert.equal(drivers.chatgpt.log[1].effort, "low");
  const turns = await turnsOf(server, chat);
  assert.deepEqual(turns.map(({ question: asked, status }) => [asked, status]), [["slow", "failed"], ["Weiter.", "completed"]]);
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "click-2", question: "Weiter." })).status, 409);
});

test("the same click twice while the sign-in is looked up lets the answer go on once", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "slow", { model_id: GPT }));
  await until(() => answer.text().includes("event: delta"));
  app.runs.stop(chat, app.runs.running.get(chat).request, "device_offline");
  await answer.finish();
  const [{ id: turn }] = await turnsOf(server, chat);
  const click = () => server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "click-1", turn, question: "Go on." });
  const { refusal } = app.providers;
  let go, asked = 0;
  const wait = new Promise((resolve) => { go = resolve; });
  app.providers.refusal = () => "signed_out";
  app.providers.seen = async () => {
    asked += 1;
    if (asked === 1) await wait;
    app.providers.refusal = refusal;
  };
  const first = click();
  await until(() => asked === 1);
  assert.deepEqual((await click()).json, { status: "success" });
  await until(() => app.runs.idle);
  go();
  assert.deepEqual((await first).json, { status: "success" });
  assert.deepEqual([drivers.chatgpt.log.length, app.store.get(chat).turns.length], [2, 2]);
  await until(() => app.runs.idle);
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: GPT }));
  assert.deepEqual((await click()).json, { status: "success" }, "it did go on, also when the chat has done so since");
  assert.equal(app.store.get(chat).turns.length, 3);
});

test("helpers of a cut-off answer go on in their own chats, finished ones as well and nothing by itself", async (t) => {
  const one = await computer(t);
  const { server } = one;
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand("hi", { task: "slow hush", model: GPT })));
  await until(() => live(cut)?.helpers[0].state === "done" && live(cut).helpers[1].step === null && one.drivers.chatgpt.log.length === 1);
  await until(() => one.app.store.children(chat).every(({ sessions, turns }) => turns.length && Object.keys(sessions).length));
  const next = await computer(t, await powerCut(server, one));
  const [turn] = await turnsOf(server, chat);
  assert.deepEqual(entries(turn)[0].helpers.map(({ state }) => state), ["done", "failed"]);

  const use = `use ${JSON.stringify([["message_helper", { helper: 2, message: "Go on with it." }], ["wait_for_helpers", {}], ["message_helper", { helper: 2, message: "once more" }], ["message_helper", { helper: 1, message: "you too" }], ["wait_for_helpers", {}]])}`;
  const { data } = last(await goOn(server, chat, use));
  const [asked] = next.drivers.claude.log;
  assert.match(asked.text, /Its helpers, under their numbers for this answer:\n1\. Part 1 \(Claude Opus\): done\n\nHello from the fake plan\.\n2\. Part 2 \(GPT Test\): cut off: The computer stopped .* `message_helper` lets it go on\n\n\[Incomplete helper response\]\nHello[ \d]*\n<\/answer_cut_off>/);
  assert.match(data.response, /^Helper 2 goes on\.\n2\. Part 2 \(GPT Test\): done\n\nHello from the fake plan\.\nHelper 2 goes on\.\nHelper 1 goes on\.\n1\. Part 1 .*: done\n\nHello from the fake plan\.\n--\n2\. Part 2 .*: done\n\nHello/);
  assert.equal(next.drivers.claude.log[1].session, one.drivers.claude.log[1].id, "the finished one knows what it did before the power cut");
  const [helped] = next.drivers.chatgpt.log;
  assert.equal(helped.session, one.drivers.chatgpt.log[0].id, "in its own record");
  assert.match(helped.text, /It was the answer to: slow hush\nThe person has [^\n]*\nHello[ \d]*\n<\/answer_cut_off>\n\nGo on with it\.$/);
  const again = entries((await turnsOf(server, chat))[1])[0].helpers;
  assert.deepEqual(again.map(({ id, state }) => [id, state]), [[entries(turn)[0].helpers[1].id, "done"]]);
  assert.ok(next.app.runs.idle);
});

test("two identical helper questions after a power cut reject the old answer independently", async (t) => {
  const first = await computer(t);
  const { server } = first;
  const chat = await newChat(server);
  server.greeting.news = true;
  first.app.runs.news.linked(true);
  const cut = server.request("POST", "/agent", question(chat, hand("choose", "choose")));
  const helpers = await until(() => {
    const list = live(cut)?.helpers;
    return list?.length === 2 && list.every(one => one.waiting) && list;
  });
  const running = async (id) => (await server.ask("GET", `/bookmarks/${id}/conversation`)).json.running;
  const [{ id, request }, other] = helpers;
  const keys = helpers.map(one => one.question_key);
  for (const key of keys) assert.match(key, /^[a-f0-9]{32}$/);
  assert.notEqual(keys[0], keys[1]);
  const before = (await running(id)).hold;
  assert.equal((await running(other.id)).hold.request, before.request);
  await until(() => server.said.filter(one => one.t === "news" && one.chat === chat && one.kind === "waiting").length === 2);
  // A hard loss of power cannot send the graceful shutdown's withdrawals.
  first.app.runs.news.send = () => false;
  const disk = await powerCut(server, first);
  const from = server.said.length;
  const restarted = await computer(t, disk);
  const [turn] = await turnsOf(server, chat);
  const withdrawn = server.said.slice(from).filter(one => one.t === "news" && one.chat === chat);
  assert.deepEqual(new Set(withdrawn.map(one => one.question)), new Set(keys));
  assert.deepEqual(withdrawn.map(one => one.kind), ["answered", "over"]);
  assert.ok(entries(turn)[0].helpers.every(one => !one.waiting && !one.question_key));
  for (const helper of helpers) {
    const [child] = await turnsOf(server, helper.id);
    assert.equal(child.agent_activity.find(item => item.kind === "hold").state, "over");
  }
  const ask = helper => ["message_helper", { helper, message: "choose" }];
  const resumed = goOn(server, chat, `use ${JSON.stringify([ask(1), ask(2), ["wait_for_helpers", {}]])}`);
  const current = key => until(async () => { const now = await running(key); return now?.hold && now; });
  const [next, sibling] = await Promise.all([current(id), current(other.id)]);
  assert.equal(next.hold.request, before.request);
  assert.notEqual(next.client_request_id, request);
  assert.notEqual(next.hold.id, before.id);
  const questions = () => restarted.app.runs.tasks.describe(chat).questions;
  const fresh = questions();
  assert.equal(fresh.length, 2);
  assert.notEqual(fresh[0], fresh[1]);
  for (const key of fresh) {
    assert.match(key, /^[a-f0-9]{32}$/);
    assert.ok(!keys.includes(key));
  }
  const decide = (key, run, hold, action) => server.ask("POST", `/agent/chats/${key}/requests/${run}/hold`, { id: hold.id, ...action });
  const yes = { action: "choose", choice: 1 };
  assert.equal((await decide(id, request, before, yes)).json.code, "not_running");
  assert.equal((await decide(id, next.client_request_id, before, yes)).json.code, "hold_over");
  assert.deepEqual((await running(id)).hold, next.hold);
  assert.deepEqual(questions(), fresh);
  assert.equal((await decide(id, next.client_request_id, next.hold, { action: "deny" })).status, 200);
  assert.deepEqual((await running(other.id)).hold, sibling.hold);
  assert.deepEqual(questions(), [fresh[1]]);
  assert.equal((await decide(other.id, sibling.client_request_id, sibling.hold, yes)).status, 200);
  const result = last(await resumed).data.response;
  assert.match(result, /"action":"deny"/);
  assert.match(result, /"picked":\[1\]/);
});

test("a new message after a cut-off answer has nothing of its helpers", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand("hush")));
  await until(() => live(cut)?.helpers[0].state === "running");
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await cut.finish();
  const { data } = last(await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["message_helper", { helper: 1, message: "x" }]])}`)));
  assert.match(data.response, /REFUSED There is no helper 1/);
});

test("an answer goes on once, whichever page asks and however late", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const cut = async (text) => {
    const answer = server.request("POST", "/agent", question(chat, text));
    await until(() => answer.text().includes("event: delta"));
    app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
    await answer.finish();
    return (await turnsOf(server, chat)).at(-1).id;
  };
  const turn = await cut("slow");
  assert.equal(last(await server.ask("POST", "/agent", question(chat, "Go on.", { resume: true, turn }))).type, "final");
  const asked = drivers.claude.log.length;
  assert.equal((await server.ask("POST", "/agent", question(chat, "Go on.", { resume: true, turn }))).json.code, "not_resumable");
  await cut("slow again");
  assert.equal((await server.ask("POST", `/agent/chats/${chat}/resume`, { client_request_id: "late", turn, question: "Go on." })).json.code, "not_resumable");
  assert.equal(drivers.claude.log.length, asked + 1);
});

test("a Stop is final, also when the program dies before the provider has heard it", async (t) => {
  for (const end of [powerCut, async (server, one) => { await one.app.stop(); return { server, home: one.home }; }]) {
    const one = await computer(t);
    const chat = await newChat(one.server);
    const answer = one.server.request("POST", "/agent", question(chat, "slow"));
    await until(() => answer.text().includes("event: delta"));
    const run = one.app.runs.running.get(chat);
    run.session.stop = () => {};
    one.app.runs.stop(chat, run.request);
    await computer(t, await end(one.server, one));
    const [turn] = await turnsOf(one.server, chat);
    assert.deepEqual([turn.agent_failure.code, turn.agent_failure.resumable, "stopped" in turn], ["cancelled", undefined, false]);
  }
});

test("an answer whose last word was not written down any more counts as cut off", async (t) => {
  const one = await computer(t);
  const chat = await newChat(one.server);
  let kept;
  const { conclude } = one.app.runs;
  one.app.runs.conclude = function (...args) {
    kept = path.join(one.home, "kept");
    this.saveNow(args[0]);
    fs.cpSync(path.join(one.home, "accounts"), kept, { recursive: true });
    return conclude.apply(this, args);
  };
  await one.server.ask("POST", "/agent", question(chat, "command"));
  await one.app.stop();
  fs.rmSync(path.join(one.home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(one.home, "accounts"));
  const next = await computer(t, { server: one.server, home: one.home });
  await goOn(one.server, chat, "Go on.");
  assert.match(next.drivers.claude.log[0].text, /^<answer_cut_off>/);
});

test("helpers of an answer that broke off can go on, but not on a plan that is still used up", async (t) => {
  const one = await computer(t);
  const { server, app } = one;
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand("slow hush", { task: "limit", model: GPT })));
  await until(() => live(cut)?.helpers[0].state === "running" && live(cut).helpers[1].state === "failed" && app.store.children(chat).every(({ sessions }) => Object.keys(sessions).length));
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await cut.finish();
  await app.stop();
  const next = await computer(t, { server, home: one.home });
  const use = `use ${JSON.stringify([["message_helper", { helper: 1, message: "Go on." }], ["message_helper", { helper: 2, message: "Go on." }], ["stop_helper", { helper: 1 }]])}`;
  const { data } = last(await goOn(server, chat, use));
  assert.match(data.response, /^Helper 1 goes on\.\nREFUSED Helper 2 cannot go on: The plan's limit is reached\./);
  assert.equal(next.drivers.chatgpt.log.length, 0);
});

test("a personally stopped helper stays stopped while its program closes across a continuation", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand({ task: "slow hush", model: GPT })));
  await until(() => live(cut)?.helpers[0].state === "running" && drivers.chatgpt.log.length === 1);
  const [{ id, request }] = live(cut).helpers;
  const { session } = app.runs.running.get(id);
  const stop = session.stop.bind(session);
  session.stop = () => {};
  try {
    assert.ok(app.runs.stop(id, request));
    app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
    const turn = last(await cut.finish()).data.saved_answer.turn;
    assert.equal(entries(turn)[0].helpers[0].code, "cancelled");
    const resumed = await goOn(server, chat, `use ${JSON.stringify([["message_helper", { helper: 1, message: "Go on." }]])}`);
    assert.match(last(resumed).data.response, /REFUSED There is no helper 1/);
    assert.equal(drivers.chatgpt.log.length, 1);
  } finally { stop(); }
});

test("a helper goes on only once its program has dealt with the Stop", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand({ task: "slow hush", model: GPT })));
  await until(() => live(cut)?.helpers[0].state === "running" && drivers.chatgpt.log.length === 1);
  const [{ id }] = live(cut).helpers;
  const before = app.runs.running.get(id);
  const stop = before.session.stop.bind(before.session);
  before.session.stop = () => {};
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await cut.finish();
  assert.equal(app.runs.running.get(id), before);
  const again = goOn(server, chat, `use ${JSON.stringify([["message_helper", { helper: 1, message: "Go on, slow hush." }], ["wait_for_helpers", {}]])}`);
  await until(() => Boolean(app.runs.running.get(chat)?.helpers[0]?.waking));
  await sleep(30);
  assert.deepEqual([app.runs.running.get(id), drivers.chatgpt.log.length], [before, 1]);
  stop();
  await until(() => drivers.chatgpt.log.length === 2);
  const { request } = app.runs.running.get(id);
  assert.notEqual(request, before.request);
  assert.equal(app.runs.stop(id, request), true);
  assert.match(last(await again).data.response, /failed: stopped by the user/);
});

test("nothing begins in a chat that is being deleted", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hi"));
  const gate = Promise.withResolvers();
  let releasing = false;
  app.runs.release = async () => { releasing = true; await gate.promise; };
  const gone = server.request("DELETE", `/chats/${chat}`);
  try {
    await until(() => releasing);
    assert.equal((await server.ask("POST", "/agent", question(chat, "more"))).status, 409);
  } finally {
    gate.resolve();
  }
  assert.equal((await gone.finish()).status, 200);
  assert.equal((await server.ask("POST", "/agent", question(chat, "more"))).status, 404);
});

test("files and the end of a very long answer reach a provider that was not there", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const file = "cd".repeat(16);
  await server.ask("PUT", `/files/${chat}/${file}?name=note.txt`, Buffer.from("hello"), { type: "application/octet-stream" });
  await server.ask("POST", "/agent", question(chat, `read ${"x".repeat(150_000)}`, { file_ids: [file] }));
  const turn = app.store.turn(chat, 1);
  app.store.saveTurn({ ...turn, assistant_response: `${"y".repeat(150_000)} the very end` });
  await server.ask("POST", "/agent", question(chat, "and you?", { model_id: GPT }));
  const [asked] = drivers.chatgpt.log;
  assert.match(asked.text, /^<earlier_in_this_chat>\nPerson: read x+ \[…\]\n\[attached: note-\w+\.txt\]\n\nAnswer \(Claude Opus\): \[…\] y+ the very end\n<\/earlier_in_this_chat>\n\nand you\?$/);
  assert.deepEqual(asked.attachments.map(({ name, source }) => [/^note-/.test(name), fs.readFileSync(source, "utf8")]), [[true, "hello"]]);
});

test("cut off a second time while it still waited in line, it can go on all the same", async (t) => {
  const one = await computer(t, { slots: 1 });
  const { server } = one;
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, "command and slow"));
  await until(() => cut.text().includes("event: delta"));
  const { request } = one.app.runs.running.get(chat);
  one.app.runs.running.get(chat).writer.tool({ id: "x", name: "command", state: "running", command: "npm run build" });
  one.app.runs.stop(chat, request, "provider_error");
  await cut.finish();
  for (let i = 0; i < 2; i += 1) {
    const other = server.request("POST", "/agent", question(await newChat(server), "slow"));
    await until(() => other.text().includes("event: delta"));
  }
  const again = server.request("POST", "/agent", question(chat, "Go on.", { resume: true, turn: (await turnsOf(server, chat)).at(-1).id }));
  await until(() => one.app.runs.running.get(chat)?.queued);
  const next = await computer(t, { ...await powerCut(server, one), slots: 1 });
  void again;
  const turn = (await turnsOf(server, chat)).at(-1);
  assert.equal(turn.agent_failure.resumable, true);
  assert.equal(last(await goOn(server, chat, "Go on.")).data.turn.status, "completed");
  assert.match(next.drivers.claude.log[0].text, /<answer_cut_off>[^]*npm run build \(cut off, may have taken effect\)/);
});

for (const sent of [false, true]) {
  test(`a power cut ${sent ? "after" : "before"} dispatch preserves the delivery state of a question and its file`, async t => {
    const one = await computer(t);
    const { server, drivers } = one;
    const chat = await newChat(server);
    const file = "cd".repeat(16);
    await server.ask("PUT", `/files/${chat}/${file}?name=note.txt`, Buffer.from("contents"), { type: "application/octet-stream" });
    const gate = Promise.withResolvers(), reached = Promise.withResolvers();
    t.after(gate.resolve);
    const open = drivers.claude.open.bind(drivers.claude);
    drivers.claude.open = async options => {
      const session = await open(options);
      session.ask = async (text, emit, { begin }) => {
        if (sent) assert.equal(await begin(), null);
        reached.resolve();
        return gate.promise;
      };
      return session;
    };
    server.request("POST", "/agent", question(chat, "first question", { file_ids: [file] }));
    await reached.promise;
    assert.equal(Boolean(one.app.store.turn(chat, 1).withheld), !sent);
    const next = await computer(t, await powerCut(server, one));
    gate.resolve({ k: "failed", code: "interrupted" });
    await server.ask("POST", "/agent", question(chat, "next", { model_id: GPT }));
    const [{ text, attachments }] = next.drivers.chatgpt.log;
    assert.equal(text.includes("first question"), sent);
    assert.deepEqual(attachments.map(({ source }) => fs.readFileSync(source, "utf8")), sent ? ["contents"] : []);
  });
}

test("after a power cut a continuation already sent before the first word remains in history", async t => {
  const one = await computer(t);
  const { app, server, drivers } = one;
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "command crash"));
  const first = app.store.turn(chat, 1);
  first.agent_activity.push({ kind: "tool", name: "vm_exec", command: "deploy-thing", status: "cancelled" });
  app.store.saveTurn(first);
  const open = drivers.claude.open.bind(drivers.claude);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  drivers.claude.open = async options => {
    const session = await open(options);
    session.ask = async (text, emit, { begin }) => await begin() || gate.promise;
    return session;
  };
  const turn = (await turnsOf(server, chat))[0];
  server.request("POST", "/agent", question(chat, "Do this instead", { resume: true, turn: turn.id }));
  await until(() => app.runs.running.get(chat)?.sentAt);
  assert.equal(app.store.turn(chat, 2).sent, true);
  assert.equal(publicTurn(app.store.turn(chat, 2)).sent, undefined);
  const next = await computer(t, await powerCut(server, one));
  gate.resolve({ k: "failed", code: "interrupted" });
  assert.equal(next.app.store.turn(chat, 2).sent, undefined);
  await server.ask("POST", "/agent", question(chat, "next", { model_id: GPT }));
  const [{ text }] = next.drivers.chatgpt.log;
  assert.match(text, /Person: Do this instead/);
  assert.match(text, /<answer_cut_off>[^]*deploy-thing \(cut off, may have taken effect\)/);
  assert.equal(text.match(/deploy-thing/g).length, 1);
});

test("a helper keeps the time its plan is free again, also when only its own chat knows it", async (t) => {
  const { app } = await computer(t);
  const parent = app.store.create({});
  const child = app.store.create({ parent: { chat: parent.id, turn: "t" } });
  const at = "2030-01-01T00:00:00.000Z";
  const own = { id: turnIdOf(child.id, "r"), chat_id: child.id, position: 1, status: "failed", error_code: "limit_reached", failed_at: at, agent_failure: { code: "limit_reached", resets_at: at }, assistant_response: "" };
  app.store.saveTurn(own);
  app.store.save({ ...child, turn_count: 1, turns: [own.id] });
  const turn = { agent_activity: [{ helpers: [{ id: child.id, request: "r", state: "running" }] }] };
  app.runs.helpers.settle(turn, "interrupted");
  assert.deepEqual([turn.agent_activity[0].helpers[0].code, turn.agent_activity[0].helpers[0].resets_at], ["limit_reached", at]);
});

for (const stage of ["before the first request", "while waiting for the result"]) {
  for (const action of ["cancelled", "interrupted", "pause"]) {
    test(`helper ${stage}: ${action} and restart`, async (t) => {
      const first = await computer(t);
      const { server, app, drivers, home } = first;
      const chat = await newChat(server);
      const early = stage === "before the first request";
      const gate = Promise.withResolvers();
      let waiting = false;
      if (early) drivers.chatgpt.before = () => { waiting = true; return gate.promise; };
      const answer = server.request("POST", "/agent", question(chat, hand({ task: early ? "hi" : "hush", model: GPT })));
      await until(() => early ? waiting : drivers.chatgpt.log.length);
      const run = app.runs.running.get(chat);
      const [{ helper }] = run.helpers;
      const childRun = app.runs.running.get(helper.id);
      if (action === "pause") {
        assert.ok(run.pause({ kind: "safety", reason: "Check this step." }));
        gate.resolve();
        await until(() => !run.entry.session.alive);
        assert.equal(drivers.chatgpt.log.length, early ? 0 : 1);
        assert.equal(run.helping, 0);
        const decision = await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/hold`, { id: run.holds.hold.id, action: "continue" });
        assert.equal(decision.status, 200);
      } else {
        app.runs.stop(chat, run.request, action);
        gate.resolve();
      }
      await answer.finish();
      await until(() => app.runs.idle);
      assert.equal(Boolean(childRun.sentAt), !early || action === "pause");
      assert.equal(drivers.chatgpt.log.length, Number(!early) + Number(action === "pause"));
      await app.stop();
      const next = await computer(t, { server, home });
      const [turn] = await turnsOf(server, chat);
      const [child] = await turnsOf(server, helper.id);
      const code = action === "pause" ? "" : action;
      assert.deepEqual([turn.error_code || "", child.error_code || "", entries(turn)[0].helpers[0].code], [code, code, code]);
      assert.equal(Boolean(turn.agent_failure?.resumable), action === "interrupted");
      assert.ok(next.app.runs.idle);
      assert.equal(next.drivers.chatgpt.log.length + next.drivers.claude.log.length, 0);
    });
  }
}

test("a Stop while interruption is in progress stays final for the answer and helper after a power cut", async (t) => {
  const first = await computer(t);
  const { server, app, drivers } = first;
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, hand({ task: "hush", model: GPT })));
  await until(() => drivers.chatgpt.log.length);
  const run = app.runs.running.get(chat);
  const [{ helper }] = run.helpers;
  app.runs.stop(chat, run.request, "interrupted");
  app.runs.stop(chat, run.request);
  await computer(t, await powerCut(server, first));
  const [turn] = await turnsOf(server, chat);
  const [child] = await turnsOf(server, helper.id);
  assert.deepEqual([turn.error_code, turn.agent_failure.resumable, child.error_code], ["cancelled", undefined, "cancelled"]);
});

test("a crash between saving the parent's Stop and signalling the child leaves both cancelled", async (t) => {
  const first = await computer(t);
  const { app, server } = first;
  const chat = await newChat(server);
  server.request("POST", "/agent", question(chat, hand({ task: "hush", model: GPT })));
  await until(() => first.drivers.chatgpt.log.length);
  const run = app.runs.running.get(chat);
  const [{ helper }] = run.helpers;
  const next = await computer(t, await powerCut(server, first, (save) => {
    const stop = app.runs.helpers.stop.bind(app.runs.helpers);
    app.runs.helpers.stop = (...args) => {
      app.runs.helpers.stop = stop;
      save();
      stop(...args);
    };
    assert.ok(app.runs.stop(chat, run.request));
  }));
  const [main] = await turnsOf(server, chat);
  const [child] = await turnsOf(server, helper.id);
  assert.deepEqual([main.error_code, child.error_code, child.agent_failure.resumable], ["cancelled", "cancelled", undefined]);
  assert.equal((await server.ask("POST", "/agent", question(chat, "Continue", { resume: true, turn: main.id }))).status, 409);
  assert.equal(next.drivers.chatgpt.log.length + next.drivers.claude.log.length, 0);
});

for (const [model_id, nextModel] of [["plan:claude:opus", "plan:claude:opus"], [GPT, GPT], [GPT, "plan:claude:opus"]]) {
  test(`an unreported result survives a power cut during its follow-up (${model_id} to ${nextModel})`, async (t) => {
    const first = await computer(t);
    const { server, app } = first;
    const chat = await newChat(server);
    const answer = server.request("POST", "/agent", question(chat, hand("recall", "hush")));
    const [helper] = await until(() => live(answer)?.helpers[0].state === "done" && live(answer).helpers);
    const note = await server.ask("POST", `/agent/chats/${helper.id}/requests/${helper.request}/notes`, { text: "hush more", note_id: "0123456789ab" });
    assert.equal(note.status, 200);
    await until(() => app.runs.running.get(helper.id)?.begun);
    const next = await computer(t, await powerCut(server, first));
    const driver = model_id === GPT ? next.drivers.chatgpt : next.drivers.claude;
    const turn = (await turnsOf(server, chat)).at(-1);
    const resumed = server.request("POST", "/agent", question(chat, "hush", { resume: true, turn: turn.id, model_id }));
    await until(() => next.app.runs.running.get(chat)?.begun);
    assert.equal(driver.log[0].text.match(/Told: nothing/g)?.length, 1);
    const again = await computer(t, await powerCut(server, next));
    await resumed.finish();
    await goOn(server, chat, 'use [["wait_for_helpers",{}]]', { model_id: nextModel });
    const [asked] = (nextModel === GPT ? again.drivers.chatgpt : again.drivers.claude).log;
    assert.equal(asked.text.match(/Told: nothing/g)?.length || 0, model_id === nextModel ? 0 : 1);
    assert.equal(again.app.store.get(helper.id).turn_count, 2);
  });
}

test("a helper stays read-only across a restart and repeated messages", async (t) => {
  const one = await computer(t);
  const { server } = one;
  const chat = await newChat(server);
  const cut = server.request("POST", "/agent", question(chat, hand({ task: "slow hush", read_only: true })));
  await until(() => live(cut)?.helpers[0].state === "running" && one.drivers.claude.log.length === 2);
  assert.equal(one.drivers.claude.log[1].access, "read");
  const next = await computer(t, await powerCut(server, one));
  const more = [["message_helper", { helper: 1, message: "continue", read_only: false }], ["wait_for_helpers", {}]];
  const { data } = last(await goOn(server, chat, `use ${JSON.stringify([...more, ...more])}`));
  assert.deepEqual(entries(data.turn).map(({ helpers }) => helpers[0].read_only), [true, true]);
  assert.deepEqual(next.drivers.claude.log.map(({ access }) => access), ["own", "read", "read"]);
});

test("resuming with a lower parent grant narrows the editor and keeps the reviewer read-only", async (t) => {
  const first = await granted(t);
  const { server, browser, folder, project } = first;
  const chat = await newChat(server);
  const tasks = hand({ task: "hush", model: GPT, read_only: true }, { task: "hush", read_only: false });
  const cut = browser.at(server, { id: folder, access: "all", follow_auto: true, consent: 2 }).request("POST", "/agent", question(chat, tasks));
  await until(() => live(cut)?.helpers.length === 2 && first.drivers.chatgpt.log.length && first.drivers.claude.log.length === 2);
  assert.deepEqual([first.drivers.chatgpt.log[0].access, first.drivers.claude.log[1].access], ["read", "all"]);
  const next = await computer(t, { ...await powerCut(server, first), userHome: first.user });
  assert.equal((await server.ask("PATCH", `/chats/${chat}/access`, { access: "folder" })).status, 200);
  const again = [1, 2].map(helper => ["message_helper", { helper, message: "continue", read_only: false }]);
  const { data } = last(await goOn(browser.at(server, { id: folder, access: "folder" }), chat, `use ${JSON.stringify([...again, ["wait_for_helpers", {}]])}`));
  assert.equal(data.turn.status, "completed");
  const [main, editor] = next.drivers.claude.log;
  const [reader] = next.drivers.chatgpt.log;
  assert.deepEqual([main.access, reader.access, editor.access], ["folder", "read", "folder"]);
  assert.deepEqual([reader.workspace, editor.workspace, reader.commands, reader.tools], [project, project, "", null]);
});
