/** Who reads over what runs at set times, and what the person hears of it (connect/planned.mjs, connect/news.mjs). */
import assert from "node:assert/strict";
import test from "node:test";

import { countPlaces } from "../../connect/counted.mjs";
import { FakeServer, sleep, until } from "./helpers.mjs";
import { HOUR, MORNING, planner } from "./planner.mjs";

process.env.TZ = "Europe/Berlin";

const CHATGPT = "plan:chatgpt:gpt-test";
const DAY = 24 * HOUR;
const told = (server) => server.said.filter(({ t }) => t === "news").map(({ t: _, ...rest }) => rest);
const reviewed = (setup, runs = 1) => until(async () => { const task = await setup.only(); return task.runs.length === runs && (task.runs[0].objections !== undefined || task.runs[0].unchecked) && task; });
const turnOf = async ({ server }, { chat, runs }) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns.find(({ id }) => id === runs[0].turn);
const told_ = async (t, options = {}) => planner(t, { server: await FakeServer.open(t, { greeting: { news: true, planned_news: true }, ...options }) });
const quiet = `use ${JSON.stringify([["nothing_new", {}]])}`;

// Reviewers -------------------------------------------------------------------

test("a task has no reviewer until the person chose one, and then each run is checked with no page open", async (t) => {
  const setup = await planner(t);
  const { json: { task: bare } } = await setup.plan();
  assert.equal(bare.check, null);
  const { json: { task } } = await setup.change(bare.id, { check: { source: "other", model_id: CHATGPT, depth: "work", findings_to_agent: true } });
  assert.deepEqual([task.check.source, task.check.provider, task.next], ["other", "chatgpt", bare.next]);
  setup.go(MORNING);
  const done = await reviewed(setup);
  assert.equal(done.runs[0].state, "done");
  assert.equal(setup.drivers.chatgpt.log.length, 1);
  const { agent_review: review } = await until(async () => { const turn = await turnOf(setup, done); return turn.agent_review.status !== "running" && turn; });
  assert.equal(review.audit.reviewers[0].provider, "openai");
  assert.equal(done.runs[0].objections, countPlaces(review.audit).total);
  assert.ok(done.runs[0].objections > 0);
  assert.equal((await setup.change(bare.id, { check: null })).json.task.check, null);
});

test("a reviewer that cannot read takes nothing from the run", async (t) => {
  const setup = await planner(t);
  await setup.plan({ check: { source: "other", model_id: CHATGPT } });
  setup.app.providers.outcome("chatgpt", { k: "failed", code: "limit_reached", resets_at: Date.now() + HOUR }, Date.now());
  setup.go(MORNING);
  const task = await setup.settled("done");
  assert.equal(task.runs[0].unchecked, true);
  assert.equal(task.enabled, true);
});

test("a reviewer the server does not leave open is left out as well", async (t) => {
  const setup = await planner(t, { server: await FakeServer.open(t, { checks: { claude: ["consens"], chatgpt: [] } }) });
  await setup.plan({ check: { source: "other", model_id: CHATGPT } });
  setup.go(MORNING);
  assert.equal((await setup.settled("done")).runs[0].unchecked, true);
  assert.equal(setup.drivers.chatgpt.log.length, 0);
});

test("consens as the reviewer stands in the turn for the page that opens the chat", async (t) => {
  const setup = await planner(t);
  await setup.plan({ check: { source: "consens" } });
  setup.go(MORNING);
  const task = await setup.settled("done");
  assert.equal((await turnOf(setup, task)).agent_settings.check, "consens");
  assert.equal(task.runs[0].unchecked, undefined);
});

test("a task taken over from another app keeps where it came from, also once it is changed", async (t) => {
  const { app, plan, change } = await planner(t);
  const taken = "0123456789abcdef";
  // A page that sends only the alias can still take over a confirmed release.
  assert.equal((await plan({ taken })).json.code, "models_unavailable");
  app.providers.states.claude.models = [{ id: "opus", label: "Claude Opus 5.6" }];
  const { json: { task } } = await plan({ taken });
  assert.equal(task.model, "Claude Opus 5.6");
  assert.equal(task.taken, taken);
  assert.equal((await change(task.id, { text: "something else" })).json.task.taken, taken);
  assert.equal((await plan({ taken: "../x" })).status, 422);
});

test("another plan for the task takes its reviewer away unless one comes along, and what is no reviewer is refused", async (t) => {
  const { plan, change } = await planner(t);
  const { json: { task } } = await plan({ check: { source: "other", model_id: CHATGPT } });
  assert.equal((await change(task.id, { text: "something else" })).json.task.check.source, "other");
  assert.equal((await change(task.id, { model_id: CHATGPT, reasoning_effort: "default" })).json.task.check, null);
  for (const check of [{ source: "me" }, "other", 7]) assert.equal((await change(task.id, { check })).status, 422);
  for (const more of [{ mail: "yes" }, { only_news: 1 }]) assert.equal((await change(task.id, more)).status, 422);
});

// Only with news ----------------------------------------------------------------

test("a run that says it brought nothing new is not told, the first one and one the person began are", async (t) => {
  const setup = await told_(t);
  const { json: { task: { id } } } = await setup.plan({ text: quiet, only_news: true });
  setup.go(MORNING);
  const first = await setup.settled("done");
  assert.deepEqual([first.runs[0].quiet, first.unread], [undefined, true]);
  await until(() => told(setup.server).length === 1);
  await setup.server.ask("POST", `/chats/${first.chat}/seen`, { turn: first.runs[0].turn });

  setup.go(MORNING + DAY);
  await until(async () => (await setup.only()).runs.length === 2);
  const second = await setup.settled("done");
  assert.deepEqual([second.runs[0].quiet, second.unread], [true, false]);
  assert.match(setup.drivers.claude.log.at(-1).text, /nothing_new/);
  await sleep(50);
  assert.equal(told(setup.server).length, 1);

  await setup.browser.send(setup.server, `POST /planned/${id}/run`, { request: "click-1" });
  await until(async () => { const { runs } = await setup.only(); return runs.length === 3 && runs[0].state === "done"; });
  assert.equal((await setup.only()).runs[0].quiet, undefined);
  await until(() => told(setup.server).length === 2);
});

test("without its word a run is told, and nobody else has the tool", async (t) => {
  const setup = await told_(t);
  await setup.plan({ only_news: true });
  const names = (chat) => setup.app.runs.toolbox.parts.find((part) => part.planned).tools({ chat }).map(({ name }) => name);
  for (const day of [0, 1]) {
    setup.go(MORNING + day * DAY);
    await until(async () => { const { runs } = await setup.only(); return runs.length === day + 1 && runs[0].state === "done"; });
  }
  const { chat, runs } = await setup.only();
  assert.equal(runs[0].quiet, undefined);
  await until(() => told(setup.server).length === 2);
  assert.deepEqual(names(chat), ["prepare_schedule"]);
});

test("what a reviewer objects to is told after all", async (t) => {
  const setup = await told_(t);
  await setup.plan({ only_news: true, check: { source: "other", model_id: CHATGPT } });
  setup.go(MORNING);
  await reviewed(setup);
  await until(() => told(setup.server).length === 1);
  await setup.change((await setup.only()).id, { text: quiet });
  setup.go(MORNING + DAY);
  const task = await reviewed(setup, 2);
  assert.ok(task.runs[0].objections > 0);
  assert.deepEqual([task.runs[0].quiet, task.unread], [undefined, true]);
  await until(() => told(setup.server).length === 2);
  assert.deepEqual([told(setup.server)[1].kind, told(setup.server)[1].task.run], ["done", task.runs[0].turn]);
});

// Mail, Telegram and what has no answer --------------------------------------------

test("the news of a run says which run it was and where the person wants to hear of it, and not a word of the task", async (t) => {
  const setup = await told_(t);
  const { json: { task } } = await setup.plan({ name: "Zebra 4711", telegram: false });
  assert.deepEqual([task.mail, task.telegram, task.only_news], [true, false, false]);
  setup.go(MORNING);
  const { chat, runs } = await setup.settled("done");
  await until(() => told(setup.server).length === 1);
  assert.deepEqual(told(setup.server), [{ chat, kind: "done", task: { run: runs[0].turn, mail: true, telegram: false } }]);
  await setup.browser.send(setup.server, `POST /planned/${task.id}/run`, { request: "click-1" });
  await until(() => told(setup.server).length === 2);
  assert.equal(told(setup.server)[1].task.mail, false, "whoever pressed the button is there");
});

test("one that runs more often than daily writes no mails until the person wants them", async (t) => {
  const { plan, change } = await planner(t);
  const { json: { task } } = await plan({ when: { every: "hourly" } });
  assert.deepEqual([task.mail, task.telegram], [false, false]);
  assert.equal((await change(task.id, { mail: true })).json.task.mail, true);
});

test("a server that knows nothing of tasks hears what it always did", async (t) => {
  const setup = await planner(t, { server: await FakeServer.open(t, { greeting: { news: true } }) });
  await setup.plan({ when: { every: "once", at: new Date(MORNING).toISOString() } });
  setup.go(MORNING);
  const { chat } = await setup.settled("done");
  await until(() => told(setup.server).length === 1);
  await setup.plan();
  setup.app.access.grant("own");
  setup.app.planned.turnOff(setup.app.planned.tasks.values().next().value, "access_denied");
  await sleep(30);
  assert.deepEqual(told(setup.server), [{ chat, kind: "done" }]);
});

test("tasks that turn themselves off are told once, however many there are, and one the person paused is not", async (t) => {
  const setup = await told_(t);
  const project = { id: setup.folder, access: "folder" };
  await setup.plan({ project });
  await setup.plan({ project, mail: false });
  const { json: { task } } = await setup.plan();
  await setup.server.ask("PATCH", `/planned/${task.id}`, { enabled: false });
  setup.app.access.grant("own");
  setup.app.enforce();
  await until(() => told(setup.server).length === 1);
  setup.app.enforce();
  await setup.list();
  await sleep(30);
  const [news, ...more] = told(setup.server);
  assert.deepEqual(more, []);
  assert.deepEqual([news.chat, news.kind, news.task.mail], ["", "off", true]);
});

test("a task for one time that could not run is told, one that comes again is not", async (t) => {
  const setup = await told_(t);
  await setup.plan({ when: { every: "once", at: new Date(MORNING).toISOString() } });
  setup.go(MORNING + 3 * HOUR);
  await until(() => told(setup.server).length === 1);
  assert.equal(told(setup.server)[0].kind, "missed");
  await setup.plan();
  setup.go(MORNING + DAY + 3 * HOUR);
  await until(async () => (await setup.list()).some(({ when, runs }) => when.every === "daily" && runs[0]?.state === "missed"));
  await sleep(30);
  assert.equal(told(setup.server).length, 1);
});

test("why a task was turned off stands until it is resumed, whatever else is changed", async (t) => {
  const setup = await planner(t);
  const { plan, change, only, app } = setup;
  const { json: { task } } = await plan();
  app.planned.turnOff(app.planned.find(task.id), "access_denied");
  await change(task.id, { mail: false });
  const { off, enabled, mail } = await only();
  assert.deepEqual([off, enabled, mail], ["access_denied", false, false]);
  await change(task.id, { enabled: true });
  assert.equal((await only()).off, "");
});
