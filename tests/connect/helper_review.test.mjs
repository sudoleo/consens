/** Whether a reviewer read an answer is known to the models: about other chats, about their own, and about a helper they had reviewed. */
import assert from "node:assert/strict";
import test from "node:test";

import { reviewState, reviewTold } from "../../connect/reviewed.mjs";
import { computer, frames, granted, newChat, question, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus";
const GPT = "plan:chatgpt:gpt-test";
const check = (more = {}) => ({ source: "other", model_id: GPT, depth: "work", ...more });
const use = (...calls) => `use ${JSON.stringify(calls)}`;
const part = (task, more = {}) => ["delegate", { tasks: [{ title: "Part", task, ...more }] }];
const last = (result) => result.frames.at(-1).data;
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const reviews = (drivers) => [...drivers.claude.log, ...drivers.chatgpt.log].filter(({ review }) => review);
const helperOf = (turn) => turn.agent_activity.findLast((item) => item.helpers).helpers[0];
const steps = (turn) => turn.agent_activity.filter(({ name }) => name === "review_helper");
const settled = (server, chat) => until(async () => { const turn = (await turnsOf(server, chat)).at(-1); return turn?.agent_review && turn.agent_review.status !== "running" && turn; });

test("an agent has a helper's work reviewed: the reviewer reads the steps, the agent its notes, the person both", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const { turn, response } = last(await server.ask("POST", "/agent", question(chat, use(part("command and edit"), ["review_helper", { helper: 1, model: GPT }]))));
  assert.match(response, /1\. Part \(Claude Opus\): Reviewed by ChatGPT: \d+ notes? (?:is|are) open\./);
  assert.match(response, /claims of the reviewer that can be right or wrong:\n\{"on":"answer"/);
  assert.equal(reviews(drivers).length, 1, "and nobody reviews the chat's own answer for it");
  const [reader] = reviews(drivers);
  const { answer, work } = JSON.parse(reader.text);
  assert.equal(answer, "Hello from the fake plan.");
  assert.ok(work.some(({ command }) => command === "python3 sum.py"));
  assert.ok(work.some(({ changed }) => changed?.some(({ path, lines }) => path === "notes.txt" && lines)), "also the lines it changed");
  assert.deepEqual(steps(turn).map(({ status, title, label }) => [status, title, label]), [["succeeded", "Part", "GPT Test"]]);
  const [helped] = await turnsOf(server, helperOf(turn).id);
  assert.deepEqual([helped.agent_review.status, helped.agent_review.audit.reviewers[0].model.label], ["succeeded", "GPT Test"]);
  assert.equal(turn.agent_review, undefined);
});

test("the reviewer the person chose reads it with what they told their reviewers, and the agent sees neither", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const { response } = last(await server.ask("POST", "/agent", question(chat, use(part("hi"), ["review_helper", { helper: 1 }]), { check: check({ reviewer_instructions: "Look at the tides." }) })));
  assert.match(response, /Reviewed by ChatGPT/);
  assert.doesNotMatch(response, /tides/);
  await settled(server, chat);
  assert.equal(reviews(drivers).length, 2, "the chat's own answer is reviewed all the same");
  for (const { instructions } of reviews(drivers)) assert.match(instructions, /Look at the tides\./);
});

test("each result is reviewed once, and a helper that goes on knows the notes", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const review = ["review_helper", { helper: 1, model: GPT }];
  const { turn } = last(await server.ask("POST", "/agent", question(chat, use(part("hi"), review, review, ["message_helper", { helper: 1, message: "Mend that." }], ["wait_for_helpers", {}], review))));
  assert.equal(reviews(drivers).length, 2);
  assert.equal(steps(turn).length, 2);
  const mended = drivers.claude.log.find(({ text }) => text.endsWith("Mend that."));
  assert.match(mended.text, /"on":"answer"/);
});

test("why nothing is reviewed is said, and nothing is paid for it", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const refusal = async (...calls) => {
    const { response } = last(await server.ask("POST", "/agent", question(chat, use(...calls))));
    return /^REFUSED .*$/m.exec(response)[0];
  };
  assert.match(await refusal(part("hi"), ["review_helper", { helper: 1 }]), /^REFUSED The person chose no model of their plans as reviewer for this chat/);
  assert.match(await refusal(part("hi"), ["review_helper", { helper: 1, model: "consens:pro" }]), /^REFUSED "consens:pro" cannot be used/);
  assert.match(await refusal(part("signedout"), ["review_helper", { helper: 1, model: OPUS }]), /^REFUSED Helper 1 is over without a complete answer/);
  assert.match(await refusal(["review_helper", { helper: 1, model: GPT }]), /^REFUSED There is no helper 1/);
  app.checks.welcome({ claude: ["same", "consens"], chatgpt: [] }, ["work"]);
  await until(() => app.providers.refusal("claude", "opus") === null);
  assert.match(await refusal(part("hi"), ["review_helper", { helper: 1, model: GPT }]), /^REFUSED This model cannot review that helper right now/);
  assert.equal(reviews(drivers).length, 0);
});

test("where no plan may review, the tool is not there", async (t) => {
  const { server, app } = await computer(t);
  const names = () => app.runs.helpers.tools().map(({ name }) => name);
  assert.ok(names().includes("review_helper"));
  app.checks.welcome({ claude: ["consens"], chatgpt: [] }, []);
  assert.ok(!names().includes("review_helper"));
  assert.ok(server);
});

test("a message of the person comes through during the review, and with the answer the review ends", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, use(part("pause"), ["review_helper", { helper: 1, model: GPT }]));
  const answer = server.request("POST", "/agent", body);
  await until(() => [...app.runs.running.values()].some(({ review, session }) => review && session));
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/notes`, { note_id: "0123456789ab", text: "Hurry." });
  const { turn, response } = last(await answer.finish());
  assert.match(response, /A message arrived, so this returned before the review of helper 1 was over/);
  assert.deepEqual(steps(turn).map(({ status }) => status), ["cancelled"]);
  await until(() => app.runs.idle);
  const [helped] = await turnsOf(server, helperOf(turn).id);
  assert.notEqual(helped.agent_review.status, "running");
});

test("a Stop on the answer ends the review of its helper as well", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const body = question(chat, use(part("pause"), ["review_helper", { helper: 1, model: GPT }]));
  const answer = server.request("POST", "/agent", body);
  await until(() => frames(answer.text()).some(({ type, data }) => type === "activity" && data.name === "review_helper" && data.status === "running"));
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  const { saved_answer: { turn } } = last(await answer.finish());
  await until(() => app.runs.idle);
  const [helped] = await turnsOf(server, helperOf(turn).id);
  assert.equal(helped.agent_review.status, "cancelled");
});

test("another chat reads whether an answer was reviewed, by whom and with what result", async (t) => {
  const { server, browser, folder } = await granted(t);
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "all" }, ...more }));
  const [plain, read, asks] = [await newChat(server), await newChat(server), await newChat(server)];
  await say(plain, "plain");
  await say(read, "read this", { check: check({ findings_to_agent: true }) });
  await settled(server, read);
  await until(async () => (await turnsOf(server, read)).at(-1).agent_review.audit.feedback.status === "done");
  const told = async (...call) => { await say(asks, use(call)); return (await turnsOf(server, asks)).at(-1).assistant_response; };
  const [listed, found] = [await told("list_chats", {}), await told("search_chats", {})];
  for (const words of [listed, found]) {
    const of = (title) => words.split("\n\n").find((entry) => entry.startsWith(`"${title}"`));
    assert.match(of("plain"), /No reviewer read it\./);
    assert.match(of("read this"), /Reviewed by ChatGPT: 1 note is open, 1 was corrected in the answer\./);
  }
  assert.match(await told("read_chat", { chat_id: read }), /Review of this answer: Reviewed by ChatGPT/);
  assert.match(await told("read_chat", { chat_id: plain }), /Review of this answer: No reviewer read it\./);
});

test("a chat knows of its own answers whether they were reviewed, and whether this one will be", async (t) => {
  const { server } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "one"));
  await server.ask("POST", "/agent", question(chat, "two", { check: check({ findings_to_agent: true }) }));
  await settled(server, chat);
  await until(async () => (await turnsOf(server, chat)).at(-1).agent_review.audit.feedback.status === "done");
  const { response } = last(await server.ask("POST", "/agent", question(chat, use(["read_chat", { chat_id: "this" }]))));
  assert.match(response, /^This answer is number 3 of this chat\. No reviewer is set for this answer\.\n\nAnswer 2: Reviewed by ChatGPT/);
  assert.match(response, /\n\nAnswer 1: No reviewer read it\.\n/);
  const next = last(await server.ask("POST", "/agent", question(chat, use(["read_chat", { chat_id: "this" }]), { check: check() })));
  assert.match(next.response, /number 4 of this chat\. GPT Test reviews it afterwards\./);
});

test("what the person keeps from the models stays with them, but not that there was a review", () => {
  const reviewers = [{ provider: "openai", provider_label: "OpenAI", model: { model: "m", label: "M" }, status: "completed", summary: "Wrong year." }];
  const turn = (more = {}, audit = {}) => ({ status: "completed", agent_review: { status: "succeeded", source: "plan", audit: { reviewers, claims: [], unplaced: [{ mark: 1, kind: "wrong", note: "It was 1999." }], ...audit }, ...more } });
  assert.equal(reviewTold(turn()), "Reviewed by ChatGPT: 1 note is open. What was said there is not passed on to models.");
  assert.match(reviewTold(turn({ for_agent: true })), /ChatGPT said: Wrong year\.\nThe open notes.*\n\{"on":"answer","kind":"wrong","reviewers":1,"note":"It was 1999\."\}$/);
  assert.equal(reviewState(turn({ status: "running" }, { reviewers: [] })), "consens is reviewing it right now.");
  assert.equal(reviewState(turn({ status: "failed" }, { reviewers: [{ ...reviewers[0], status: "failed", failure: { code: "limit_reached" } }] })).startsWith("A review by ChatGPT did not come about: "), true);
  assert.equal(reviewState({ status: "failed" }), "");
});

for (const [model, label] of [[GPT, "GPT Test"], ["plan:claude:sonnet", "Claude Sonnet"]]) {
  test(`${label} reaches a working Opus helper and returns its thorough review once`, async (t) => {
    const { server, app, drivers } = await computer(t);
    app.api.checks.room = async () => true;
    drivers.claude.pace = 60;
    drivers.chatgpt.pace = 20;
    const chat = await newChat(server);
    const task = model === GPT ? "sourced steps" : "sourced steps inspect only";
    const asked = server.ask("POST", "/agent", question(chat, use(part(task, { model: OPUS, review: { model, depth: "along" } }))));
    const child = await until(() => [...app.runs.running.values()].find(run => run.parent));
    const { turn, response } = last(await asked);
    assert.match(response, /Thorough: findings reached the helper live/);
    assert.equal(child.session.hints.length, 1);
    assert.match(child.session.hints[0], /That is no step/);
    const [saved] = await turnsOf(server, helperOf(turn).id);
    assert.equal(saved.agent_settings.live_review, "sent");
    assert.equal(saved.agent_review.status, "succeeded");
    assert.equal(saved.agent_review.depth, "along");
    assert.deepEqual(steps(turn).map(step => [step.status, step.label]), [["succeeded", label]]);
    assert.equal(new Set(reviews(drivers).map(log => log.id)).size, 1);
    assert.equal(turn.agent_review, undefined);
  });
}

test("quick and normal are explicit choices, including for a helper that goes on", async (t) => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const { turn, response } = last(await server.ask("POST", "/agent", question(chat, use(
    part("command and edit", { review: { model: GPT, depth: "answer" } }),
    ["message_helper", { helper: 1, message: "command and edit", review: { model: GPT, depth: "work" } }],
    ["wait_for_helpers", {}],
  ))));
  const [one, two] = await turnsOf(server, helperOf(turn).id);
  assert.deepEqual([one.agent_review.depth, two.agent_review.depth], ["answer", "work"]);
  assert.match(response, /Normal: review at the end/);
  const logs = reviews(drivers).map(row => JSON.parse(row.text));
  assert.equal(logs.length, 2);
  assert.ok(!logs[0].work);
  assert.ok(logs[1].work.some(entry => entry.command === "python3 sum.py"));
});

test("an unavailable live reviewer never silently turns into a quick review", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  app.api.checks.depths = ["work"];
  const { response } = last(await server.ask("POST", "/agent", question(chat, use(part("hi", { review: { model: GPT, depth: "along" } })))));
  assert.match(response, /REFUSED .*review depth is unavailable/);
  assert.equal(reviews(drivers).length, 0);
});

test("the helper reports a final check alone when live reading could not start", async (t) => {
  const { server, app, drivers } = await computer(t);
  app.api.checks.room = async () => false;
  drivers.claude.pace = 50;
  const chat = await newChat(server);
  const { turn, response } = last(await server.ask("POST", "/agent", question(chat, use(
    part("sourced steps", { review: { model: OPUS, depth: "along" } }),
  ))));
  const [saved] = await turnsOf(server, helperOf(turn).id);
  assert.equal(saved.agent_settings.live_review, "unavailable");
  assert.equal(saved.agent_review.status, "succeeded");
  assert.match(response, /Live review unavailable. Final review only./);
  assert.doesNotMatch(response, /reached the helper live/);
});

test("a later interruption does not erase the reviewer's completed live round", async (t) => {
  const { server, app, drivers } = await computer(t);
  app.api.checks.room = async () => true;
  drivers.claude.pace = 60;
  drivers.chatgpt.pace = 20;
  const chat = await newChat(server);
  const asked = server.ask("POST", "/agent", question(chat, use(part("steps", { review: { model: GPT, depth: "along" } }))));
  const child = await until(() => [...app.runs.running.values()].find(run => run.parent && run.watch?.read));
  child.watch.stop("no_room");
  const { turn, response } = last(await asked);
  const [saved] = await turnsOf(server, helperOf(turn).id);
  assert.equal(saved.agent_settings.live_review, "read");
  assert.equal(saved.agent_settings.live_interrupted, true);
  assert.equal(saved.agent_review.status, "succeeded");
  assert.match(response, /Thorough: read along. Live review was interrupted after a completed round/);
  assert.doesNotMatch(response, /Final review only/);
});

test("stopping the helper during the final review leaves the answer and stops its reviewer", async (t) => {
  const { server, app } = await computer(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, use(part("pause", { review: { model: GPT, depth: "work" } }))));
  const reading = await until(() => [...app.runs.running.values()].find(run => run.review && run.session));
  assert.ok(reading.following);
  assert.equal(app.runs.stop(reading.chat, reading.following), true);
  const { turn, response } = last(await answer.finish());
  const [saved] = await turnsOf(server, helperOf(turn).id);
  assert.equal(saved.status, "completed");
  assert.equal(saved.agent_review.status, "cancelled");
  assert.match(response, /did not come about/);
  assert.doesNotMatch(response, /Normal: review at the end/);
  await until(() => app.runs.idle);
});

test("thorough review pauses the helper and waits for the person", async (t) => {
  const { server, app, drivers } = await computer(t);
  app.api.checks.room = async () => true;
  drivers.claude.pace = 60;
  drivers.chatgpt.pace = 20;
  const chat = await newChat(server);
  const asked = server.ask("POST", "/agent", question(chat, use(part("risky steps", { review: { model: GPT, depth: "along" } }))));
  const child = await until(() => [...app.runs.running.values()].find(run => run.parent && run.holds?.hold));
  const card = child.holds.hold;
  assert.equal(card.kind, "safety");
  assert.equal(card.reviewer, "GPT Test");
  assert.equal(child.parent.one.helper.waiting, true);
  const choice = await server.ask("POST", `/agent/chats/${child.chat}/requests/${child.request}/hold`, { id: card.id, action: "continue" });
  assert.equal(choice.status, 200);
  const { turn } = last(await asked);
  const [saved] = await turnsOf(server, helperOf(turn).id);
  assert.equal(saved.agent_activity.find(event => event.kind === "hold").state, "continue");
  assert.equal(saved.agent_review.status, "succeeded");
});

for (const automatic of [true, false]) test("version evidence: a helper review shows its own answer " + (automatic ? "on delegation" : "on request"), async t => {
  const { server, drivers } = await computer(t);
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    if (options.review) session.ask = async (...args) => ({ ...await ask(...args), model: "claude-haiku-5-5" });
    return session;
  };
  const choice = { model: OPUS, depth: "answer" };
  const calls = automatic ? [part("hi", { model: GPT, review: choice })] : [part("hi", { model: GPT }), ["review_helper", { helper: 1, ...choice }]];
  const { turn } = last(await server.ask("POST", "/agent", question(chat, use(...calls))));
  const [helped] = await turnsOf(server, helperOf(turn).id);
  assert.equal(helped.agent_review.audit.reviewers[0].model.label, "Claude Haiku 5.5");
  assert.equal(helped.agent_review.audit.reviewers[0].model.answered_model, "claude-haiku-5-5");
  assert.equal(steps(turn).at(-1).label, "Claude Haiku 5.5");
});

test("version evidence: a new helper round starts with its choice, not the last answer", async t => {
  const { app, server, drivers } = await computer(t);
  const chat = await newChat(server);
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = (text, emit, more) => {
      emit({ k: "model", model: "claude-haiku-5-5" });
      return ask(text, emit, more);
    };
    return session;
  };
  const labels = [];
  const helpers = app.runs.helpers, begin = helpers.begin.bind(helpers);
  helpers.begin = (one, ...args) => { labels.push([one.label, one.helper.label]); return begin(one, ...args); };
  const { turn } = last(await server.ask("POST", "/agent", question(chat, use(part("hi"), ["message_helper", { helper: 1, message: "Again." }], ["wait_for_helpers", {}]))));
  assert.equal(helperOf(turn).label, "Claude Haiku 5.5");
  assert.deepEqual(labels, [["Claude Opus", "Claude Opus"], ["Claude Opus", "Claude Opus"]]);
});

test("answer evidence: the live helper review names the model that requested the pause", async t => {
  const { server, app, drivers } = await computer(t);
  app.api.checks.room = async () => true;
  drivers.chatgpt.pace = 60;
  drivers.claude.pace = 20;
  const open = drivers.claude.open.bind(drivers.claude);
  drivers.claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    if (options.review) session.ask = async (...args) => ({ ...await ask(...args), model: "claude-opus-5-7" });
    return session;
  };
  const chat = await newChat(server);
  const asked = server.ask("POST", "/agent", question(chat, use(part("risky steps", { model: GPT, review: { model: OPUS, depth: "along" } }))));
  const child = await until(() => [...app.runs.running.values()].find(run => run.parent && run.holds?.hold));
  const card = child.holds.hold;
  await server.ask("POST", `/agent/chats/${child.chat}/requests/${child.request}/hold`, { id: card.id, action: "continue" });
  await asked;
  assert.equal(card.reviewer, "Claude Opus 5.7");
});
