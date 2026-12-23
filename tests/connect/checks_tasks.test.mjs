/** The reviewer where an answer is more than one run: with helpers, with several answers to choose from, and when it goes on after it was cut off. */
import assert from "node:assert/strict";
import test from "node:test";

import { WorkLog } from "../../connect/worklog.mjs";
import { computer, newChat, question, sleep, until } from "./helpers.mjs";

const OPUS = "plan:claude:opus";
const GPT = "plan:chatgpt:gpt-test";
const last = (result) => result.frames.at(-1);
const wish = (more = {}) => ({ source: "other", model_id: GPT, depth: "work", findings_to_agent: true, ...more });
const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...(typeof task === "string" ? { task } : task) })))}`;
const turnsOf = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const over = (review) => review && review.status !== "running" && (review.audit.feedback?.status ?? "done") === "done";
const checked = (server, chat) => until(async () => { const turn = (await turnsOf(server, chat)).at(-1); return over(turn.agent_review) && turn; });
const reviews = (drivers) => [...drivers.claude.log, ...drivers.chatgpt.log].filter(({ review }) => review);
const helpersOf = (turn) => turn.agent_activity.find((item) => item.name === "delegate").helpers;

test("helpers are not checked one by one: the reviewer reads what they were told, did and returned", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, hand("command and edit", { task: "command think", model: GPT }), { check: wish() }));
  const turn = await checked(server, chat);
  assert.equal(turn.agent_review.status, "succeeded");
  assert.equal(reviews(drivers).length, 1);
  for (const { id } of helpersOf(turn)) assert.equal((await turnsOf(server, id))[0].agent_review, undefined);
  const { work } = JSON.parse(reviews(drivers)[0].text);
  for (const number of [1, 2]) {
    const own = work.filter(({ helper }) => helper === number);
    assert.match(own[0].told_helper, new RegExp(`^Part ${number} \\((Claude Opus|GPT Test)\\)\ncommand`));
    assert.deepEqual([own[1].command, own[1].output, own[1].exit_code], ["python3 sum.py", "42\n", 0]);
    assert.equal(own.at(-1).helper_returned, "Hello from the fake plan.");
  }
  assert.ok(work.some(({ helper, changed }) => helper === 1 && changed?.some(({ path }) => path === "notes.txt")));
  assert.ok(!JSON.stringify(work).includes("thought"), "what a helper thinks stays with it");
  // Only the chat's own answer can be mended.
  assert.deepEqual([...app.checks.reviews.mender.opened.keys()], [chat]);
});

test("the steps of several helpers with the same numbers are never taken for each other's", () => {
  const log = new WorkLog({ folder: "/work" });
  for (const helper of [1, 2]) log.add({ k: "tool", id: "call-1", name: "edit", state: "running", path: "a.txt", helper });
  for (const helper of [2, 1]) log.add({ k: "wrote", steps: [{ path: "/work/a.txt", was: "", text: `by ${helper}` }], helper });
  for (const helper of [1, 2]) log.add({ k: "tool", id: "call-1", name: "edit", state: helper === 1 ? "failed" : "succeeded", path: "a.txt", helper });
  assert.deepEqual(log.summary().map(({ helper, failed, changed }) => [helper, failed, changed[0].lines.includes(`by ${helper}`)]), [[1, true, true], [2, undefined, true]]);
});

/** An answer whose reviewer stops it at a step of its first helper. */
async function halted(t, tasks, options = {}) {
  const made = await computer(t, options);
  const { server, app, drivers } = made;
  app.checks.room = async () => true;
  drivers.claude.pace = 60;
  drivers.chatgpt.pace = 20;
  const chat = await newChat(server);
  const asked = server.ask("POST", "/agent", question(chat, hand({ title: "risky", task: "steps" }, ...tasks), { check: wish({ depth: "along" }) }));
  const run = await until(() => app.runs.running.get(chat));
  const card = await until(() => run.holds.hold);
  const helpers = [...app.runs.running.values()].filter((one) => one.parent);
  const decide = (action) => server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/hold`, { id: card.id, action });
  return { ...made, chat, asked, run, card, helpers, decide };
}

test("a halt stops the helpers as well, and all of them go on together", async (t) => {
  const { asked, run, card, helpers, decide, app, drivers } = await halted(t, [{ task: "slow", model: GPT }]);
  assert.equal(card.step, "rm -rf build");
  await until(() => [run, ...helpers].every(({ entry }) => entry.session.alive === false));
  assert.deepEqual([app.runs.busy.length, helpers.map(({ over: ended, stopping }) => [ended, stopping])], [0, [[undefined, ""], [undefined, ""]]]);
  const seen = () => helpers.map(({ turn }) => JSON.stringify(turn).length);
  const before = seen();
  await sleep(200);
  assert.deepEqual(seen(), before, "nothing goes on");
  await decide("continue");
  const { turn } = last(await asked).data;
  assert.equal(turn.status, "completed");
  assert.deepEqual(helpersOf(turn).map(({ state }) => state), ["done", "done"]);
  assert.match(turn.assistant_response, /^1\. risky \(Claude Opus\): done\n\nHello from the fake plan\.\n--\n2\. Part 2 \(GPT Test\): done/);
  const again = [...drivers.claude.log, ...drivers.chatgpt.log].filter(({ text }) => text.includes("the work was paused for the user and goes on now"));
  assert.equal(again.length, 3);
  assert.equal(again.filter(({ text }) => /returns them: 1\. risky \(Claude Opus\), 2\. Part 2 \(GPT Test\)\]$/.test(text)).length, 1, "only the answer has helpers");
  assert.ok(again.every(({ session, id }) => session && session === id), "each in its own session");
});

test("a Stop at the halt ends the answer and its helpers", async (t) => {
  const { server, chat, asked, helpers, decide, app, drivers } = await halted(t, [{ task: "slow", model: GPT }]);
  await decide("deny");
  await asked;
  const [turn] = await turnsOf(server, chat);
  assert.deepEqual([turn.error_code, helpersOf(turn).map(({ state, code }) => [state, code])], ["cancelled", [["failed", "cancelled"], ["failed", "cancelled"]]]);
  await Promise.all(helpers.map(({ finished }) => finished));
  await until(() => app.runs.idle);
  assert.ok(![...drivers.claude.log, ...drivers.chatgpt.log].some(({ text }) => text.includes("goes on now")));
});

test("no helper begins while the answer stands still, and one whose plan is used up by then does not go on", async (t) => {
  const { server, asked, decide, app, chat, drivers } = await halted(t, [{ task: "slow", model: GPT }, "hi"], { slots: 2 });
  const queued = () => [...app.runs.running.values()].filter((run) => run.queued);
  await until(() => app.runs.busy.length === 0);
  app.runs.next();
  assert.deepEqual(queued().map(({ parent }) => parent.run.chat), [chat]);
  // Somebody else's question has the place meanwhile.
  assert.equal(last(await server.ask("POST", "/agent", question(await newChat(server), "hi"))).data.turn.status, "completed");
  app.runs.giveUp("chatgpt", { code: "limit_reached", resets_at: 1_900_000_000 });
  const asksOf = () => drivers.chatgpt.log.filter(({ review }) => !review).length;
  const before = asksOf();
  await decide("continue");
  const { turn } = last(await asked).data;
  assert.deepEqual([turn.status, helpersOf(turn).map(({ state, code }) => [state, code])], ["completed", [["done", ""], ["failed", "limit_reached"], ["done", ""]]]);
  assert.equal(asksOf(), before);
});

const all = (...ids) => ({ models: ids.map((model_id) => ({ model_id, reasoning_effort: "default" })) });
const answersOf = (turn) => turn.agent_activity.find((item) => item.name === "ask_several").helpers;
const wishes = { claude: wish(), chatgpt: wish({ model_id: OPUS }) };

test("of several answers only the one that is taken is checked, by the reviewer of its plan, and mended by its author", async (t) => {
  const { server, app, drivers } = await computer(t);
  const chat = await newChat(server);
  const { turn } = last(await server.ask("POST", "/agent", question(chat, "command", { ...all(OPUS, GPT), check: wish() }))).data;
  await sleep(50);
  assert.deepEqual([turn.agent_review, turn.agent_settings.check, reviews(drivers).length, app.runs.idle], [undefined, undefined, 0, true]);
  const second = answersOf(turn)[1];
  const taken = await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: second.id, checks: wishes });
  assert.deepEqual([taken.status, taken.json.turn.agent_review.status], [200, "running"]);
  const done = await checked(server, chat);
  assert.deepEqual([done.agent_review.audit.reviewers[0].provider, done.assistant_response], ["anthropic", "Hello from the real plan."]);
  assert.equal(reviews(drivers).length, 1);
  assert.deepEqual(JSON.parse(reviews(drivers)[0].text).work.map(({ command, output }) => [command, output]), [["python3 sum.py", "42\n"]]);
  const mend = drivers.chatgpt.log.find((one) => one.mend);
  assert.equal(mend.session, drivers.chatgpt.log[0].id);
  // The same click again, and the next message.
  await server.ask("POST", `/agent/chats/${chat}/turns/${turn.id}/pick`, { answer: second.id, checks: wishes });
  await server.ask("POST", "/agent", question(chat, "and now", { model_id: GPT }));
  assert.equal(reviews(drivers).length, 1);
  assert.match(drivers.chatgpt.log.at(-1).text, /"after":"Hello from the real plan\."[^]*and now$/);
});

test("an answer taken by the next message is not checked, nor one whose reviewer's plan is used up", async (t) => {
  const { server, app, drivers } = await computer(t);
  const several = async () => {
    const chat = await newChat(server);
    return { chat, turn: last(await server.ask("POST", "/agent", question(chat, "hi", all(OPUS, GPT)))).data.turn };
  };
  const one = await several();
  await server.ask("POST", "/agent", question(one.chat, "go on", { model_id: OPUS }));
  assert.equal((await turnsOf(server, one.chat))[0].agent_settings.picked, answersOf(one.turn)[0].id);
  const two = await several();
  await server.ask("POST", "/agent", question(await newChat(server), "limit", { model_id: GPT }));
  const { json } = await server.ask("POST", `/agent/chats/${two.chat}/turns/${two.turn.id}/pick`, { answer: answersOf(two.turn)[0].id, checks: wishes });
  assert.deepEqual([json.turn.agent_settings.picked, json.turn.agent_review], [answersOf(two.turn)[0].id, undefined]);
  await until(() => app.runs.idle);
  assert.equal(reviews(drivers).length, 0);
});

test("an answer that goes on after it was cut off is checked at its end, and only while the limits allow it", async (t) => {
  for (const spent of [false, true]) {
    const { server, app, drivers } = await computer(t);
    const chat = await newChat(server);
    const cut = server.ask("POST", "/agent", question(chat, "command hush", { check: wish() }));
    const run = await until(() => app.runs.running.get(chat)?.begun && app.runs.running.get(chat));
    app.runs.stop(chat, run.request, "interrupted");
    await cut;
    const [turn] = await turnsOf(server, chat);
    assert.deepEqual([turn.agent_failure.resumable, turn.agent_review, reviews(drivers).length], [true, undefined, 0]);
    if (spent) await server.ask("POST", "/agent", question(await newChat(server), "limit", { model_id: GPT }));
    const next = last(await server.ask("POST", "/agent", question(chat, "go on", { resume: true, turn: turn.id, check: wish() }))).data.turn;
    assert.equal(next.status, "completed");
    if (!spent) assert.equal((await checked(server, chat)).assistant_response, "Hello from the real plan.");
    assert.equal(reviews(drivers).length, spent ? 0 : 1);
  }
});
