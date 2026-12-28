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
