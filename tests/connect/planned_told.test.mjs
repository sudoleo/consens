/** Who reads over what runs at set times, and what the person hears of it (connect/planned.mjs, connect/news.mjs). */
import assert from "node:assert/strict";
import test from "node:test";

import { countPlaces } from "../../connect/counted.mjs";
import { FakeServer, computer, sleep, until } from "./helpers.mjs";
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
  const { plan, change } = await planner(t);
  const taken = "0123456789abcdef";
  const { json: { task } } = await plan({ taken, taken_model: "opus" });
  assert.equal(task.model, "Claude Opus");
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

async function imported(t, original, extra = {}) {
  const setup = await told_(t);
  const { app, plan, drivers: { claude } } = setup;
  const look = claude.look.bind(claude);
  const open = claude.open.bind(claude);
  const next = { version: "5.6", answer: "claude-opus-5-6" };
  claude.look = async () => claude.signedIn ? { ...await look(), models: next.version
    ? [{ id: "opus", label: "Claude Opus " + next.version, efforts: [] }]
    : [{ id: "haiku", label: "Claude Haiku 5.5", efforts: [] }] } : look();
  claude.open = async options => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (text, emit, more) => {
      const result = await ask(text, emit, more);
      emit({ k: "model", model: next.answer });
      return { ...result, model: next.answer };
    };
    return session;
  };
  await app.providers.refresh("claude");
  const { json: { task } } = await plan({ taken: "a".repeat(16), taken_model: original ?? "opus", ...extra });
  const saved = app.planned.tasks.get(task.id);
  const due = async (when = MORNING) => {
    setup.go(when);
    await until(() => saved.waits?.code || saved.runs[0]?.due === new Date(when).toISOString() && saved.runs[0].state !== "running");
    return setup.only();
  };
  return { ...setup, task, saved, claude, next, due };
}

test("task models: opus follows the alias and keeps each actual answer", async t => {
  const { next, due, claude } = await imported(t, "opus");
  const first = await due();
  next.version = "5.7";
  next.answer = "claude-opus-5-7";
  const second = await due(MORNING + DAY);
  assert.equal(first.taken_model, "opus");
  assert.deepEqual(claude.log.map(q => q.model), ["opus", "opus"]);
  assert.deepEqual(second.runs.map(r => r.model), ["Claude Opus 5.7", "Claude Opus 5.6"]);
  assert.equal(second.enabled, true);
});

test("task models: an old page can edit and resume an ambiguous import after an upgrade", async t => {
  const { app, change, task, saved, next, due } = await imported(t);
  delete saved.taken_model;
  next.version = "5.7";
  await app.providers.refresh("claude");
  assert.equal((await change(task.id, { enabled: true, model_id: task.model_id })).status, 200);
  assert.equal((await due()).runs[0]?.state, "done");
});

test("task models: an explicit import sends the exact id after an edit and records a different answer", async t => {
  const { next, task, due, claude, change } = await imported(t, "claude-opus-5-6");
  await change(task.id, { text: "again", model_id: task.model_id });
  next.answer = "claude-opus-5-7";
  const ran = await due();
  assert.equal(claude.log[0]?.model, "claude-opus-5-6");
  assert.equal(ran.model, "Claude Opus 5.6");
  assert.equal(ran.runs[0].model, "Claude Opus 5.7");
});

for (const [reason, original, code] of [
  ["logout", "opus", "signed_out"], ["logout", "claude-opus-5-6", "signed_out"], ["missing alias", "opus", "model_unavailable"],
  ["missing release", "claude-opus-5-6", "model_unavailable"], ["alias moved", "claude-opus-5-6", "model_unavailable"],
]) test("task models: news at the first missed dispatch after " + reason + " for " + original, async t => {
  const { claude, next, due, server } = await imported(t, original);
  if (reason === "logout") claude.signedIn = false;
  else next.version = reason === "alias moved" ? "5.7" : "";
  const task = await due();
  assert.equal(task.runs[0]?.code, code);
  assert.equal(task.off, "");
  assert.equal(claude.log.length, 0);
  await until(() => told(server).length);
  assert.equal(told(server).length, 1);
  if (code === "model_unavailable") assert.equal(told(server)[0].task.reason, code);
});

test("task models: an empty confirmed offer is not an invitation to dispatch an alias", async t => {
  const { claude, due, server } = await imported(t, "opus");
  const look = claude.look.bind(claude);
  claude.look = async () => ({ ...await look(), models: [], detail: "models_empty" });
  const task = await due();
  assert.equal(claude.log.length, 0);
  assert.equal(task.enabled, true);
  await until(() => told(server).length);
});

for (const [detail, model] of [
  ["models_unavailable", "claude-opus-5-6"], ["claude_models_unconfirmed", "opus"], ["claude_models_unconfirmed", "claude-opus-5-6"],
]) test("task models: " + detail + " neither authorizes nor disables " + model, async t => {
  const { claude, due, server, saved, go, only } = await imported(t, model);
  const look = claude.look.bind(claude);
  claude.look = async () => ({ ...await look(), models: [], detail });
  let task = await due();
  const lasts = detail === "claude_models_unconfirmed";
  if (lasts) {
    // Claude may confirm them any moment: the run waits its two hours before it is missed.
    assert.deepEqual([saved.waits.code, task.runs, told(server).length], [detail, [], 0]);
    go(MORNING + 2 * HOUR + 60_000);
    await until(() => saved.runs.length);
    task = await only();
  }
  assert.equal(claude.log.length, 0);
  assert.equal(task.runs[0]?.code, lasts ? detail : "provider_busy");
  assert.equal(task.enabled, true);
  await until(() => told(server).length);
});

for (const reason of ["bare name", "missing", "program refusal", "during limit"]) test("a missed model recovers after " + reason, async t => {
  const { claude, next, due, server, app } = await imported(t, "claude-opus-5-6");
  let down = true;
  const look = claude.look.bind(claude);
  claude.look = async () => {
    const state = await look();
    if (down && reason === "bare name") return { ...state, models: [{ id: "opus", label: "Claude Opus", efforts: [] }] };
    if (down && reason === "during limit") return { ...state, state: "limited", models: [], detail: "limit_reached" };
    return state;
  };
  if (reason === "missing") next.version = "";
  const open = claude.open.bind(claude);
  claude.open = async options => {
    const session = await open(options);
    if (down && reason === "program refusal") session.ask = async () => ({ k: "failed", code: "model_unavailable" });
    return session;
  };
  const failed = await due();
  await until(() => told(server).length);
  assert.deepEqual([failed.enabled, failed.off, failed.runs[0].code, told(server)[0].task.reason], [true, "", "model_unavailable", "model_unavailable"]);
  assert.equal(claude.log.length, 0);
  await due(MORNING + DAY);
  down = false;
  next.version = "5.6";
  const back = await due(MORNING + 2 * DAY);
  assert.equal(back.runs[0].state, "done");
  assert.equal(claude.log[0].model, "claude-opus-5-6");
  await until(() => told(server).some(n => n.kind === "done"));
  assert.equal(told(server).length, 2);
  app.runs.closeWarm(back.chat);
  next.version = "";
  await due(MORNING + 3 * DAY);
  await until(() => told(server).length >= 3);
  assert.equal(told(server)[2].task.reason, "model_unavailable");
});

test("a one-time refusal stays visible with one actionable notice", async t => {
  const { next, due, server } = await imported(t, "claude-opus-5-6", { when: { every: "once", at: new Date(MORNING).toISOString() } });
  next.version = "";
  const task = await due();
  await until(() => told(server).length);
  assert.deepEqual([task.over, task.off, task.runs[0].state, task.runs[0].code], [true, "", "failed", "model_unavailable"]);
  assert.deepEqual(told(server).map(one => one.task.reason), ["model_unavailable"]);
});

test("the sign-in notice identifies Claude, without task or account data", async t => {
  const { claude, due, server } = await imported(t, "opus");
  claude.signedIn = false;
  await due();
  await until(() => told(server).length);
  assert.deepEqual(told(server).map(one => one.task.reason), ["signed_out"]);
});

for (const code of ["model_unavailable", "signed_out"]) {
  for (const handed of [false, true]) test("an outage survives restart, " + code + ", first notice handed over: " + handed, async t => {
    const { app, due, server, claude, next, home, user, time } = await imported(t, "claude-opus-5-6");
    if (code === "signed_out") claude.signedIn = false;
    else next.version = "";
    if (!handed) app.runs.news.send = () => false;
    assert.equal((await due()).runs[0].code, code);
    await until(() => handed ? told(server).length : app.runs.news.waiting.size);
    await app.stop();
    const { app: again, drivers } = await computer(t, { server, home, userHome: user, start: false, hosts: { planned: { now: () => time.now, again: 0 } } });
    again.clock.now = () => time.now;
    if (code === "signed_out") drivers.claude.signedIn = false;
    else drivers.claude.look = claude.look;
    await again.start();
    await until(() => again.link.up);
    for (let i = 1; i <= 2; i++) {
      time.now = MORNING + i * DAY;
      again.clock.check();
      await until(() => again.planned.list().tasks[0].runs[i]?.code === code && !again.runs.running.size);
      await server.ask("GET", "/planned");
      assert.deepEqual(told(server).map(item => item.task.reason), [code]);
    }
  });

  test("an outage handed over on reconnect waits for success before another notice: " + code, async t => {
    const { app, due, server, claude, next } = await imported(t, "opus");
    const news = app.runs.news, send = news.send;
    const down = yes => { if (code === "signed_out") claude.signedIn = !yes; else next.version = yes ? "" : "5.6"; };
    down(true);
    news.send = () => false;
    assert.equal((await due()).runs[0].code, code);
    assert.equal(news.waiting.size, 1);
    news.send = send;
    news.linked(true, true);
    await until(() => told(server).length);
    assert.equal((await due(MORNING + DAY)).runs[0].code, code);
    assert.deepEqual(told(server).map(item => item.task.reason), [code]);
    down(false);
    assert.equal((await due(MORNING + DAY * 2)).runs[0].state, "done");
    down(true);
    assert.equal((await due(MORNING + DAY * 3)).runs[0].code, code);
    assert.deepEqual(told(server).map(item => item.task.reason || item.kind), [code, "done", code]);
  });
}

test("an outage of each kind is told once until success and limits are still told each time", async t => {
  const { claude, next, due, server } = await imported(t, "opus");
  const open = claude.open;
  next.version = "";
  for (const day of [0, 1, 2, 3]) {
    claude.signedIn = day % 2 === 0;
    assert.equal((await due(MORNING + day * DAY)).runs[0].code, claude.signedIn ? "model_unavailable" : "signed_out");
  }
  claude.signedIn = true;
  next.version = "5.6";
  claude.open = async options => {
    const session = await open(options);
    session.ask = async () => ({ k: "failed", code: "limit_reached" });
    return session;
  };
  for (const day of [4, 5]) assert.equal((await due(MORNING + day * DAY)).runs[0].code, "limit_reached");
  await server.ask("GET", "/planned");
  assert.deepEqual(told(server).map(item => item.task.reason || item.kind), ["model_unavailable", "signed_out", "failed", "failed"]);
});
