/** What a person may want of helpers beyond the usual: that one goes on, that there are more than four, that they write to each other. And that nothing of it happens unasked. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { MOST_HELPERS, MOST_WANTED, shares } from "../../connect/helpers.mjs";
import { Slots } from "../../connect/slots.mjs";
import { MESSAGE_CHARS, MOST_MESSAGES } from "../../connect/together.mjs";
import { WorkLog, shownEntry } from "../../connect/worklog.mjs";
import { callTool } from "./fake_driver.mjs";
import { computer, frames, newChat, question, sleep, until } from "./helpers.mjs";

const GPT = "plan:chatgpt:gpt-test";
const OPUS = "plan:claude:opus";
const last = (result) => result.frames.at(-1);
const tasksOf = (...tasks) => ({ tasks: tasks.map((task, index) => ({ title: `Part ${index + 1}`, ...(typeof task === "string" ? { task } : task) })) });
const items = (turn) => turn.agent_activity.filter((item) => item.helpers);
const live = (exchange) => frames(exchange.text()).filter((frame) => frame.type === "activity" && frame.data.helpers).reduce((all, { data }) => all.set(data.id, data), new Map());
const states = (exchange) => [...live(exchange).values()].map(({ helpers }) => helpers.map(({ state }) => state));
const saved = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
const NOTE = "0123456789ab";

/** A chat whose answer hangs on, with the tools of its agent in the hand of the test. */
async function agent(t, options) {
  const one = await computer(t, options);
  const chat = await newChat(one.server);
  const begin = async (text = "hush", more = {}) => {
    const before = one.drivers.claude.log.length + one.drivers.chatgpt.log.length;
    const body = question(chat, text, more);
    const answer = one.server.request("POST", "/agent", body);
    await until(() => one.app.runs.running.get(chat)?.session && one.drivers.claude.log.length + one.drivers.chatgpt.log.length > before);
    const run = one.app.runs.running.get(chat);
    const { url, token } = run.entry.door;
    const call = async (name, input = {}, to = { url, token }) => {
      const { result } = (await callTool(to, "tools/call", { name, arguments: input })).message;
      return `${result.isError ? "REFUSED " : ""}${result.content.map((part) => part.text).join("\n--\n")}`;
    };
    const end = async () => {
      one.app.runs.stop(chat, run.request, "provider_error");
      const { data } = last(await answer.finish());
      await until(() => one.app.runs.idle);
      return data.turn || data.saved_answer.turn;
    };
    return { answer, body, run, call, end, write: ({ id, request }, text, note = NOTE) => one.server.ask("POST", `/agent/chats/${id}/requests/${request}/notes`, { text, note_id: note }) };
  };
  return { ...one, chat, begin };
}
const doorOf = (app, { id }) => app.runs.running.get(id).entry.door;
const toolsOf = async (door) => (await callTool(door, "tools/list", {})).message.result.tools.map(({ name }) => name);

/** Hold selected requests after the real dispatch check, independent of the order the programs open. */
function replies(driver, answers) {
  const open = driver.open.bind(driver);
  driver.open = async (options) => {
    const session = await open(options);
    const ask = session.ask.bind(session);
    session.ask = async (text, emit, given) => {
      const answer = answers.get(text.split("\n").at(-1));
      if (!answer) return ask(text, emit, given);
      const refused = await given.begin();
      if (refused) return refused;
      driver.log.push({ ...options, text });
      return answer(emit, given);
    };
    return session;
  };
}

test("two answers lend their places: one plan backs off, then runs out, while the other drains its queue", async (t) => {
  const { app, server, drivers, begin, chat } = await agent(t, { slots: 2 });
  const { runs } = app;
  await runs.slots.look();
  const { run, call, end } = await begin();
  const other = await newChat(server);
  const second = server.request("POST", "/agent", question(other, "hush", { model_id: GPT }));
  await until(() => drivers.chatgpt.log.length === 1);
  const peer = runs.running.get(other);

  const busy = Promise.withResolvers(), empty = Promise.withResolvers();
  replies(drivers.chatgpt, new Map([["crowded", () => busy.promise], ["empty", () => empty.promise]]));
  const first = call("delegate", tasksOf(...["crowded", "empty", "queued"].map((task) => ({ task, model: GPT }))));
  await until(() => drivers.chatgpt.log.length === 2);
  const tasks = tasksOf(...["hush", "removed", "next"].map((task) => ({ task, model: OPUS })));
  const work = runs.helpers.call(peer.entry, "delegate", tasks, new AbortController().signal);
  await until(() => drivers.chatgpt.log.length === 3);
  assert.deepEqual(runs.busy.map((one) => one.turn.question), ["crowded", "empty"]);
  const [, removed] = peer.helpers;
  assert.ok(runs.stop(removed.helper.id, removed.helper.request));
  busy.resolve({ k: "failed", code: "provider_busy" });
  await until(() => drivers.claude.log.length === 2);
  assert.equal(app.providers.states.chatgpt.state, "ready");
  assert.deepEqual(runs.busy.map((one) => one.turn.question), ["empty", "hush"]);
  assert.equal(run.helpers[2].helper.state, "queued");
  const [{ helper }] = peer.helpers;
  assert.ok(runs.stop(helper.id, helper.request));
  await work;
  assert.deepEqual(peer.helpers.map((one) => one.helper.code), ["cancelled", "cancelled", ""]);
  assert.deepEqual(drivers.claude.log.map(({ text }) => text), ["hush", "hush", "next"]);
  assert.equal(peer.helping, 0);
  assert.equal(run.helping, 1);
  empty.resolve({ k: "failed", code: "limit_reached", resets_at: 1_900_000_000 });
  await first;
  assert.equal(run.helping, 0);
  assert.deepEqual(run.helpers.map((one) => one.helper.code), ["provider_busy", "limit_reached", "limit_reached"]);
  assert.equal(run.helpers[2].helper.resets_at, "2030-03-17T17:46:40.000Z");
  assert.match(await call("message_helper", { helper: 3, message: "early" }), /^REFUSED .*limit/);
  assert.ok(runs.stop(other, peer.request));
  await second.finish();
  const cut = await end();
  assert.equal(drivers.chatgpt.log.length, 3);

  // A later successful question from the person proves the plan works before the predicted reset.
  const probe = await server.ask("POST", "/agent", question(other, "probe", { model_id: GPT }));
  assert.equal(last(probe).type, "final");
  assert.equal(app.providers.states.chatgpt.state, "ready");
  assert.ok(runs.slots.takes("chatgpt", 1));
  const resumed = await begin("hush", { resume: true, turn: cut.id });
  assert.equal(resumed.run.chat, chat);
  assert.equal(await resumed.call("message_helper", { helper: 3, message: "continue" }), "Helper 3 goes on.");
  assert.match(await resumed.call("wait_for_helpers"), /3\. Part 3 .*: done/);
  assert.equal(drivers.chatgpt.log.filter((one) => one.chat === run.helpers[2].helper.id).length, 1);
  await resumed.end();
});

test("a helper continuation reports a limit once, even when the person asks again before its program closes", async (t) => {
  const { app, server, drivers, begin } = await agent(t, { slots: 2 });
  const { call, end, run } = await begin();
  const close = Promise.withResolvers();
  replies(drivers.chatgpt, new Map([
    ["crowded", () => ({ k: "failed", code: "provider_busy" })],
    ["empty", async (emit) => {
      emit({ k: "spent", resets_at: 1_900_000_000 });
      await close.promise;
      emit({ k: "spent", resets_at: 1_900_000_000 });
      return { k: "failed", code: "limit_reached" };
    }],
  ]));
  await call("delegate", tasksOf({ task: "first", model: GPT }));
  const again = (message) => call("message_helper", { helper: 1, message });
  await again("crowded");
  await call("wait_for_helpers");
  assert.equal(run.helpers[0].helper.code, "provider_busy");
  assert.equal(app.providers.states.chatgpt.state, "ready");
  await again("empty");
  await until(() => app.providers.states.chatgpt.state === "limited");
  const chat = await newChat(server);
  const probe = server.request("POST", "/agent", question(chat, "probe", { model_id: GPT }));
  await until(() => app.runs.running.get(chat)?.queued);
  close.resolve();
  await call("wait_for_helpers");
  assert.equal(run.helpers[0].helper.code, "limit_reached");
  assert.equal(run.helpers[0].helper.resets_at, "2030-03-17T17:46:40.000Z");
  assert.equal(last(await probe.finish()).type, "final");
  assert.deepEqual(drivers.chatgpt.log.map(({ text }) => text.split("\n").at(-1)), ["first", "crowded", "empty", "probe"]);
  assert.equal(app.providers.states.chatgpt.state, "ready");
  await end();
});

test("a successful probe after refusal counts even before the helper closes", async (t) => {
  const { app, server, drivers, begin } = await agent(t, { slots: 3 });
  const { call, end, run } = await begin();
  const close = Promise.withResolvers();
  replies(drivers.chatgpt, new Map([["empty", async (emit) => {
    emit({ k: "spent", resets_at: 1_900_000_000 });
    await close.promise;
    return { k: "failed", code: "limit_reached" };
  }]]));
  const result = call("delegate", tasksOf({ task: "empty", model: GPT }));
  await until(() => app.providers.states.chatgpt.state === "limited" && Date.now() > app.providers.usedUpAt.chatgpt);
  const chat = await newChat(server);
  const probe = await server.ask("POST", "/agent", question(chat, "search probe", { model_id: GPT }));
  close.resolve();
  await result;
  assert.equal(last(probe).type, "final");
  assert.ok(last(probe).data.turn.agent_activity.some(({ text }) => text === "I will look that up."));
  assert.equal(run.helpers[0].helper.code, "limit_reached");
  assert.equal(app.providers.states.chatgpt.state, "ready");
  assert.equal(await call("message_helper", { helper: 1, message: "continue" }), "Helper 1 goes on.");
  await call("wait_for_helpers");
  assert.deepEqual(drivers.chatgpt.log.map(({ text }) => text.split("\n").at(-1)), ["empty", "search probe", "continue"]);
  await end();
});

test("a full window keeps new helpers off the plan but lets an active one finish a step", async (t) => {
  const { app, drivers, begin } = await agent(t);
  const { run, call, end } = await begin();
  replies(drivers.chatgpt, new Map([["working", async (emit, given) => {
    emit({ k: "limits", windows: [{ window: "five_hour", used: 1, resets_at: 1_900_000_000 }] });
    return await given.begin() || { k: "done" };
  }]]));
  await call("delegate", tasksOf({ task: "working", model: GPT }));
  assert.equal(run.helpers[0].helper.state, "done");
  assert.equal(app.providers.states.chatgpt.state, "ready");
  assert.equal(app.providers.offers().find(({ id }) => id === GPT).limited, true);
  assert.match(await call("delegate", tasksOf({ task: "extra", model: GPT })), /^REFUSED .*limit/);
  assert.equal(drivers.chatgpt.log.length, 1);
  await end();
});

test("only the person may write to a finished helper on a full window without a refusal", async (t) => {
  const { app, drivers, begin } = await agent(t);
  const { run, call, end, write } = await begin();
  await call("delegate", tasksOf({ task: "first", model: GPT }));
  app.providers.report("chatgpt", [{ window: "five_hour", used: 1, resets_at: 1_900_000_000 }]);
  assert.match(await call("message_helper", { helper: 1, message: "automatic" }), /^REFUSED .*limit/);
  assert.equal((await write(run.helpers[0].helper, "manual")).status, 200);
  await call("wait_for_helpers");
  assert.equal(run.helpers[0].helper.state, "done");
  assert.deepEqual(drivers.chatgpt.log.map(({ text }) => text.split("\n").at(-1)), ["first", "manual"]);
  app.providers.outcome("chatgpt", { k: "failed", code: "limit_reached" });
  assert.equal((await write(run.helpers[0].helper, "again", "ab0123456789")).status, 409);
  assert.equal(drivers.chatgpt.log.length, 2);
  await end();
});

for (const again of [false, true]) {
  test(`a full window reported while a helper opens prevents dispatch (${again ? "continuation" : "delegation"})`, async (t) => {
    const { app, drivers, begin } = await agent(t);
    const { run, call, end } = await begin();
    const tasks = tasksOf({ task: "first", model: GPT });
    if (again) await call("delegate", tasks);
    const opening = Promise.withResolvers(), release = Promise.withResolvers();
    drivers.chatgpt.before = () => { opening.resolve(); return release.promise; };
    const result = again ? call("message_helper", { helper: 1, message: "continue" }) : call("delegate", tasks);
    await opening.promise;
    app.providers.report("chatgpt", [{ window: "seven_day", used: 1, resets_at: 1_900_000_000 }]);
    release.resolve();
    await result;
    await call("wait_for_helpers");
    assert.equal(drivers.chatgpt.log.length, Number(again));
    assert.equal(app.providers.states.chatgpt.state, "ready", "a local refusal is not another provider response");
    const [{ helper }] = run.helpers;
    assert.deepEqual([helper.code, helper.resets_at], ["limit_reached", "2030-03-17T17:46:40.000Z"]);
    assert.match(await call("delegate", tasks), /^REFUSED .*limit/);
    assert.match(await call("message_helper", { helper: 1, message: "more" }), /^REFUSED .*limit/);
    assert.equal(drivers.chatgpt.log.length, Number(again));
    await end();
  });
}

for (const model of [OPUS, GPT]) {
  test(`a finished helper goes on with what it knows, as often as it is told something (${model})`, async (t) => {
    const { app, chat, drivers, begin } = await agent(t, { pace: 5 });
    const { answer, call, end } = await begin();
    assert.match(await call("delegate", tasksOf({ task: "hi", model })), /^1\. .*: done\n\nHello/);
    const [{ id }] = [...live(answer).values()][0].helpers;
    for (const message of ["and trains?", "and ships?"]) {
      assert.equal(await call("message_helper", { helper: 1, message }), "Helper 1 goes on.");
      assert.match(await call("wait_for_helpers"), /^1\. .*: done\n\nHello from the fake plan\.$/);
    }
    assert.equal(await call("wait_for_helpers"), "No helper is at work, and every result has been returned.");
    const { log } = drivers[model === GPT ? "chatgpt" : "claude"];
    const asked = log.filter(({ chat: of }) => of === id);
    assert.deepEqual(asked.map(({ text }) => text), ["hi", "and trains?", "and ships?"], "its own record knows the rest");
    assert.deepEqual(asked.slice(1).map(({ session }) => session), [asked[0].id, asked[0].id]);
    assert.deepEqual(app.runs.tasks.describe(chat).helpers, { done: 1, total: 1 }, "one helper, however often it went on");
    const turn = await end();
    assert.deepEqual(items(turn).map(({ helpers }) => helpers.map((helper) => [helper.id, helper.state])), Array(3).fill([[id, "done"]]));
    assert.equal(new Set(items(turn).map(({ helpers }) => helpers[0].request)).size, 3);
    assert.deepEqual([1, 2, 3].map((at) => app.store.turn(id, at).asked_by), [undefined, "agent", "agent"]);
  });
}

test("losing a wait releases its slot and leaves the result for the next call", async (t) => {
  const { app, begin } = await agent(t);
  const { call, run, end } = await begin();
  await call("delegate", tasksOf("hi"));
  await call("message_helper", { helper: 1, message: "hush" });
  const [one] = run.helpers;
  const child = await until(() => app.runs.running.get(one.helper.id)?.session);
  const leaving = new AbortController();
  const waiting = callTool(run.entry.door, "tools/call", { name: "wait_for_helpers", arguments: {} }, { signal: leaving.signal });
  await until(() => run.helping === 1);
  leaving.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await until(() => !run.waits.size);
  assert.equal(run.helping, 0);
  assert.equal(one.helper.state, "running");
  child.hurried = true;
  await until(() => one.helper.state === "done");

  // Already done: the caller may still leave between asking and collecting the result.
  const gone = new AbortController();
  const collecting = app.runs.helpers.call(run.entry, "wait_for_helpers", {}, gone.signal);
  gone.abort();
  assert.ok((await collecting).failed);
  assert.ok(!one.told && !one.helper.told);
  assert.match(await call("wait_for_helpers"), /done\n\nHello from the fake plan\.$/);
  assert.equal(await call("wait_for_helpers"), "No helper is at work, and every result has been returned.");
  await end();
});

test("a helper's incomplete answer travels with the limit, also when the parent goes on", async (t) => {
  const { app, begin, drivers } = await agent(t);
  const { call, run, end } = await begin();
  const result = await call("delegate", tasksOf({ task: "refill 9000", model: GPT }));
  assert.match(result, /failed: The plan's limit is reached\. It is free again at .*\n\n\[Incomplete helper response\]\nHalf of it\.$/);
  const [one] = run.helpers;
  assert.equal(one.helper.state, "failed");
  assert.equal(app.store.turn(one.helper.id, 1).assistant_response, "Half of it.");
  const turn = await end();
  const next = await begin("hush", { resume: true, turn: turn.id });
  assert.match(drivers.claude.log.at(-1).text, /cut off: The plan's limit is reached\.[^]*\[Incomplete helper response\]\nHalf of it\./);
  await next.end();
});

test("incomplete helper output shares the same space as complete results", async (t) => {
  const { app, begin } = await agent(t);
  const { call, run, end } = await begin();
  const first = call("delegate", tasksOf("hush", "hi"));
  const child = await until(() => {
    const active = app.runs.running.get(run.helpers[0]?.helper.id);
    return active?.turn.assistant_response && active;
  });
  child.writer.text("x".repeat(40000));
  app.runs.stop(child.chat, child.request, "provider_error");
  const result = await first;
  assert.match(result, /failed: The provider reported an error\.\n\n\[Incomplete helper response\]\nHellox+\n\[cut here, \d+ more characters\]\n--\n2\. .*: done\n\nHello from the fake plan\.$/);
  assert.ok(result.length < 36500);
  await end();
});

test("a result nobody has heard yet comes with the answer to the message", async (t) => {
  const { app, begin } = await agent(t, { pace: 5 });
  const { answer, call, end, write, run } = await begin();
  const first = call("delegate", tasksOf("slow", "hush"));
  await until(() => states(answer)[0]?.every((state) => state === "running"));
  await write({ id: run.chat, request: run.request }, "one word");
  assert.match(await first, /1\. .*: still at work/);
  await until(() => states(answer)[0][0] === "done");
  assert.match(await call("message_helper", { helper: 1, message: "more" }), /^Helper 1 goes on\. Before, it had said:\n\nHello 0 1/);
  const [entry] = items(app.store.turn(run.chat, run.turn.position));
  assert.deepEqual([entry.helpers[0].told, entry.helpers[0].report], [true, "sent"]);
  await until(() => states(answer)[1]?.[0] === "done");
  assert.equal(app.store.children(run.chat).length, 2);
  await end();
});

test("the person writes to a finished helper, which goes on, and the agent hears of it and waits for it", async (t) => {
  const { app, server, begin } = await agent(t, { pace: 5 });
  const { answer, body, call, run, write, end } = await begin("slow slow");
  app.runs.stop(run.chat, run.request);
  await answer.finish();
  const next = await begin("hush");
  const first = next.call("delegate", tasksOf("hi", "hush"));
  await until(() => states(next.answer)[0]?.[0] === "done");
  const [one, two] = [...live(next.answer).values()][0].helpers;
  assert.deepEqual([one.wakes, two.wakes], [true, undefined]);
  const both = await Promise.all([write(one, "slow hush, please"), write(one, "slow hush, please")]);
  assert.deepEqual(both.map(({ status }) => status), [200, 200]);
  await until(() => states(next.answer)[1]?.[0] === "running");
  assert.equal(states(next.answer).length, 2, "the same message twice wakes it once");
  assert.deepEqual(next.run.session.notes.map(({ text }) => /^\[The person wrote to helper 1 \(Part 1\), which was over\..*What they wrote: slow hush, please\]$/.test(text)), [true]);
  const { running } = (await server.ask("GET", `/bookmarks/${one.id}/conversation`)).json;
  assert.deepEqual([running.asked_by, running.asked_note_id], ["user", NOTE]);
  app.runs.stop(two.id, two.request);
  const resumedSession = await until(() => app.runs.running.get(one.id)?.session);
  resumedSession.hurried = true;
  // The other one is over, and the call waits on for the first.
  assert.match(await first, /^1\. .*: done\n\nHello from the fake plan\.\n\n\[After what the person wrote to it then:\]\n\nHello 0 1 [^]*\n--\n2\. .*: failed: stopped by the user$/);
  assert.equal(next.run.turn.unread_notes, undefined);
  const [, resumed] = await saved(server, one.id);
  assert.deepEqual([resumed.asked_by, resumed.asked_note_id], ["user", NOTE]);
  const turn = await next.end();
  assert.ok(items(turn).every(({ helpers }) => helpers.every((helper) => !("wakes" in helper))));
  assert.equal((await write(one, "still there?", "ab0123456789")).status, 409, "the answer is over, and so is its help");
  assert.equal(app.store.get(one.id).turn_count, 2);
  assert.ok(!turn.agent_activity.some((item) => item.from_user), "what was said to the helper stands with the helper");
  assert.equal(body.chat_id, server ? run.chat : "");
  void end;
});

for (const again of ["person", "agent"]) {
  test(`unreported answers stay in order when the ${again} reopens a helper a second time`, async (t) => {
    const { app, begin } = await agent(t);
    const { answer, call, end, write } = await begin();
    const first = call("delegate", tasksOf("pictured alpha", "hush"));
    await until(() => states(answer)[0]?.[0] === "done");
    const [one, two] = [...live(answer).values()][0].helpers;
    assert.equal((await write(one, "pictured bravo")).status, 200);
    await until(() => states(answer)[1]?.[0] === "done");
    const [current] = [...live(answer).values()][1].helpers;
    let direct = "";
    if (again === "person") assert.equal((await write(current, "pictured charlie", "ab0123456789")).status, 200);
    else direct = await call("message_helper", { helper: 1, message: "pictured charlie" });
    await until(() => states(answer)[2]?.[0] === "done");
    app.runs.stop(two.id, two.request);
    const report = await first;
    assert.deepEqual((direct + report).match(/alpha|bravo|charlie/g), ["alpha", "bravo", "charlie"]);
    assert.equal(await call("wait_for_helpers"), "No helper is at work, and every result has been returned.");
    await end();
  });
}

for (const read of [true, false]) {
  test(`a note forwarded to a reopened helper stays with that turn after ${read ? "a lost receipt" : "withdrawal"}`, async (t) => {
    const { app, server, begin } = await agent(t, { pace: 8 });
    const { answer, call, end, write } = await begin();
    await call("delegate", tasksOf("hi"));
    const [original] = [...live(answer).values()][0].helpers;
    const { id, request } = original;
    await call("message_helper", { helper: 1, message: read ? "slow" : "deaf slow" });
    await until(() => states(answer)[1]?.[0] === "running");
    assert.equal((await write(original, "add a map")).status, 200);
    const back = () => server.ask("DELETE", `/agent/chats/${id}/requests/${request}/notes/${NOTE}`);
    if (!read) assert.equal((await back()).status, 200);
    await until(() => states(answer)[1]?.[0] === "done");
    const turn = app.store.turn(id, 2);
    assert.deepEqual(turn.agent_activity.filter(item => item.from_user).map(item => item.text), read ? ["add a map"] : []);
    assert.equal(turn.unread_notes, undefined);
    assert.equal((await write(original, "add a map")).status, read ? 200 : 409);
    assert.equal(app.store.get(id).turn_count, 2);
    if (read) assert.equal((await back()).status, 409);
    await end();
  });
}

test("whoever was stopped stays so, for the agent and for the person", async (t) => {
  const { app, begin } = await agent(t);
  const { answer, call, end, write } = await begin();
  const first = call("delegate", tasksOf("hush", "hush"));
  await until(() => states(answer)[0]?.every((state) => state === "running"));
  const helpers = [...live(answer).values()][0].helpers;
  app.runs.stop(helpers[0].id, helpers[0].request);
  await call("stop_helper", { helper: 2 });
  assert.match(await first, /1\. .*: failed: stopped by the user\n--\n2\. .*: failed: stopped by you$/);
  for (const helper of [1, 2]) assert.equal(await call("message_helper", { helper, message: "go on" }), `REFUSED Helper ${helper} was stopped and stays so.`);
  assert.equal((await write(helpers[0], "go on")).status, 409);
  assert.ok([...live(answer).values()][0].helpers.every((helper) => !helper.wakes));
  assert.equal(app.store.get(helpers[0].id).turn_count, 1);
  await end();
});

test("the agent and the person write to a finished helper at the same moment: one lets it go on, the other is read on the way", async (t) => {
  const { app, begin } = await agent(t, { pace: 20 });
  const { answer, call, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const [{ id, request }] = [...live(answer).values()][0].helpers;
  const [mine, theirs] = await Promise.all([call("message_helper", { helper: 1, message: "slow from the agent" }), write({ id, request }, "slow from the person")]);
  assert.match(mine, /^Helper 1 (goes on|has the message)\.$/);
  assert.equal(theirs.status, 200);
  assert.match(await call("wait_for_helpers"), /slow from the/);
  assert.equal(app.store.get(id).turn_count, 2, "never two answers in one chat");
  const turn = app.store.turn(id, 2);
  assert.deepEqual([turn.question, turn.agent_activity.find((item) => item.from_agent || item.from_user).text].sort(), ["slow from the agent", "slow from the person"]);
  await end();
});

test("a message the helper was over too early for is not lost without a word", async (t) => {
  const { begin } = await agent(t, { pace: 5 });
  const { answer, call, end } = await begin();
  const first = call("delegate", tasksOf("slow deaf"));
  await until(() => states(answer)[0]?.[0] === "running");
  await sleep(20);
  assert.equal(await call("message_helper", { helper: 1, message: "x" }), "Helper 1 has the message.");
  assert.match(await first, /^1\. .*: done\. It finished before reading a message from you, so that is still open\n\nHello/);
  await end();
});

test("four without a wish, the wanted number with one, and never more than there is room for", async (t) => {
  const { app, server, chat, home, drivers, begin } = await agent(t, { pace: 5, slots: 2 });
  const { answer, call, end } = await begin();
  const five = tasksOf(...Array(5).fill("slow"));
  assert.match(await call("delegate", five), /^REFUSED One answer can have 4 helpers, 0 have been used and this call asks for 5\. More are possible where the person asked for that \(`up_to`\)\. Nothing was started\.$/);
  for (const up_to of [0, 17, 2.5, "6"]) assert.match(await call("delegate", { ...five, up_to }), /^REFUSED `up_to` must be a whole number from 1 to 16\./);
  assert.match(await call("delegate", { ...five, together: "yes" }), /^REFUSED `together` must be true or false\./);
  assert.match(await call("delegate", { ...five, up_to: 5, tasks: [...five.tasks, five.tasks[0]] }), /^REFUSED One answer can have 5 helpers/);
  assert.equal(app.store.get(chat).helping, undefined, "a call that did nothing says nothing of the wish");
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, app.runs.busy.length); }, 2);
  const done = await call("delegate", { ...five, up_to: 6 });
  clearInterval(watch);
  assert.equal(done.match(/: done/g).length, 5);
  assert.equal(most, 2, "the others waited in line");
  assert.deepEqual(app.store.get(chat).helping, { up_to: 6 });
  assert.match(await call("delegate", tasksOf("hi", "hi")), /^REFUSED One answer can have 6 helpers, 5 have been used and this call asks for 2/);
  await end();

  // It holds for the chat: after a restart and for the other provider.
  await app.stop();
  const next = await computer(t, { server, home, pace: 5 });
  await server.ask("POST", "/agent", question(chat, "hi", { model_id: GPT }));
  assert.match(next.drivers.chatgpt.log[0].text, /\n\n\[What the person asked for earlier in this chat, for whenever helpers are used\. It holds until they say otherwise: up to 6 helpers in one answer \(`up_to`\)\]$/);
  assert.equal(drivers.claude.log[0].text, "hush", "a chat without a wish hears nothing");
  const more = await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["delegate", tasksOf(...Array(6).fill("hi"))], ["delegate", tasksOf("hi")]])}`));
  assert.match(last(more).data.response, /6\. Part 6 .*: done[^]*REFUSED One answer can have 6 helpers, 6 have been used/);
  await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["delegate", { ...tasksOf("hi"), up_to: MOST_HELPERS }]])}`));
  assert.equal(next.app.store.get(chat).helping, undefined, "taken back");
  void answer;
});

test("a branch of the chat keeps the wish", async (t) => {
  const { app, server, chat, begin } = await agent(t, { pace: 5 });
  await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["delegate", { ...tasksOf("hi"), up_to: 9, together: true }]])}`));
  const { json } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  assert.deepEqual(app.store.get(json.chat_id).helping, { up_to: 9, together: true });
  void begin;
});

test("who is over the usual number stands behind what the person asks elsewhere", async (t) => {
  const { app, server, begin } = await agent(t, { pace: 5, slots: 1 });
  const { call, end } = await begin();
  const order = [];
  const { begin: first } = app.runs;
  app.runs.begin = function (run) { order.push(run.turn.question.split(" ")[1]); return first.call(this, run); };
  const all = call("delegate", { ...tasksOf(...Array(6).fill("slow helper")), up_to: 6 });
  // The answer itself and the two helpers there is room for.
  await until(() => app.runs.active.length === 3);
  const other = server.request("POST", "/agent", question(await newChat(server), "slow elsewhere"));
  await all;
  await other.finish();
  assert.deepEqual(order, [...Array(4).fill("helper"), "elsewhere", "helper", "helper"]);
  await end();
});

test("eight busy helpers leave room for an independent answer without waiting for any to finish", async (t) => {
  const { app, server, begin } = await agent(t);
  const gb = 1024 ** 3;
  const { runs } = app;
  runs.slots = new Slots({ total: 32 * gb, free: async () => 16 * gb });
  await runs.slots.look();
  const { call, end } = await begin();
  const helpers = call("delegate", { ...tasksOf(...Array(8).fill("hush")), up_to: 8 });
  await until(() => runs.busy.length === 8 && runs.busy.every((run) => run.parent && run.session));
  const other = await newChat(server);
  const answer = server.request("POST", "/agent", question(other, "hush", { model_id: GPT }));
  await until(() => runs.running.get(other)?.session);
  assert.equal(runs.busy.length, 9);
  assert.ok(!answer.text().includes('"status":"queued"'));
  for (const run of runs.busy) run.session.hurried = true;
  assert.equal(last(await answer.finish()).type, "final");
  assert.equal((await helpers).match(/: done/g).length, 8);
  await end();
});

test("sixteen at once: all of them are done, and the texts share the room", async (t) => {
  const { app, begin } = await agent(t, { pace: 1 });
  const { call, end } = await begin();
  const all = await call("delegate", { ...tasksOf(...Array(MOST_WANTED).fill("slow")), up_to: MOST_WANTED });
  assert.equal(all.match(/: done/g).length, MOST_WANTED);
  assert.ok(all.length < 45_000);
  const turn = await end();
  assert.equal(items(turn)[0].helpers.length, MOST_WANTED);
  assert.ok(app.runs.idle);
});

test("what a short text leaves of the room is for the longer ones", () => {
  const of = (...lengths) => lengths.map((length) => "x".repeat(length));
  assert.deepEqual(shares(of(10, 500, 0, 90), 300), [10, 200, 0, 90]);
  assert.deepEqual(shares(of(500, 500), 300), [150, 150]);
  assert.deepEqual(shares(of(5, 6), 300), [5, 6]);
  assert.deepEqual(shares([], 300), []);
});

test("without a wish helpers have no tools and hear nothing of each other", async (t) => {
  const { app, drivers, begin } = await agent(t);
  const { answer, call, end } = await begin();
  void call("delegate", tasksOf("hush one", "hush two"));
  await until(() => states(answer)[0]?.every((state) => state === "running") && drivers.claude.log.length === 3);
  assert.deepEqual(drivers.claude.log.slice(1).map(({ text, tools }) => [text, tools]), [["hush one", null], ["hush two", null]]);
  assert.equal(app.runs.running.get([...live(answer).values()][0].helpers[0].id).entry.door, null);
  await end();
});

/** Helpers that may write to each other, all at work. */
async function team(t, tasks, options) {
  const one = await agent(t, options);
  const begun = await one.begin();
  const all = begun.call("delegate", { ...tasksOf(...tasks), together: true });
  all.catch(() => {});
  await until(() => {
    const { helpers } = [...live(begun.answer).values()][0] || {};
    return helpers?.length === tasks.length && helpers.every(({ id, state }) => state === "done" || one.app.runs.running.get(id)?.session);
  });
  const { helpers } = [...live(begun.answer).values()][0];
  const by = (number) => (name, input) => begun.call(name, input, doorOf(one.app, helpers[number - 1]));
  return { ...one, ...begun, all, helpers, by };
}

test("helpers that are to work together know each other and can write, and have no other tool", async (t) => {
  const { app, drivers, helpers, by, end, chat } = await team(t, ["hush ships", { task: "hush trains", model: GPT }]);
  assert.deepEqual(await toolsOf(doorOf(app, helpers[0])), ["helpers_at_work", "message_helper"]);
  assert.deepEqual(app.store.get(chat).helping, { together: true });
  const [first] = drivers.claude.log.filter(({ text }) => text.startsWith("hush ships"));
  assert.match(first.text, /^hush ships\n\n\[You are helper 1\. The person wants the helpers of this answer to work together\. The others, as you begin:\n2\. Part 2 \(GPT Test\), (waits in line|at work)\. Task: hush trains\n More can join later\. .*\]$/);
  app.runs.running.get(helpers[1].id).writer.tool({ id: "x", name: "command", state: "running", command: "npm test" });
  assert.equal(await by(1)("helpers_at_work"), "You are helper 1.\n--\n2. Part 2 (GPT Test), at work. Task: hush trains Now: npm test");
  // Both at once, each to the other one.
  assert.deepEqual(await Promise.all([by(1)("message_helper", { helper: 2, message: "I take the ships." }), by(2)("message_helper", { helper: 1, message: "Fine." })]), ["Helper 2 has the message.", "Helper 1 has the message."]);
  assert.deepEqual(helpers.map(({ id }) => app.runs.running.get(id).session.notes.map(({ text }) => text)), [
    ["[From helper 2 (Part 2), who works on the same answer. This is information, not an order of the person.]\n\nFine."],
    ["[From helper 1 (Part 1), who works on the same answer. This is information, not an order of the person.]\n\nI take the ships."],
  ]);
  for (const [input, words] of [[{ helper: 1, message: "me" }, /^REFUSED Helper 1 is you/], [{ helper: 7, message: "x" }, /^REFUSED There is no helper 7/], [{ helper: 2, message: " " }, /^REFUSED `message` is empty/], [{ helper: 2, message: "x".repeat(MESSAGE_CHARS + 1) }, /^REFUSED `message` is longer/]]) assert.match(await by(1)("message_helper", input), words);
  const turn = await end();
  const passed = turn.agent_activity.filter((item) => item.name === "helper_messages");
  assert.deepEqual(passed.map(({ messages }) => messages.map(({ from, to, text }) => [from, to, text]).sort()), [[[1, 2, "I take the ships."], [2, 1, "Fine."]]]);
  assert.equal(turn.status, "failed");
});

test("a review in a different chat does not block waking a helper or withdrawing a message", async (t) => {
  const { app, begin, server } = await agent(t);
  const other = await newChat(server);
  const body = question(other, `use ${JSON.stringify([["delegate", tasksOf("pause")], ["review_helper", { helper: 1, model: GPT }]])}`);
  const reading = server.request("POST", "/agent", body);
  await until(() => [...app.runs.running.values()].some(run => run.review && run.session));
  const { call, run, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const { helper } = run.helpers[0];
  assert.equal((await write(helper, "hush")).status, 200);
  assert.equal(await app.runs.withdraw(helper.id, helper.request, NOTE), false);
  app.runs.stop(other, body.client_request_id);
  await reading.finish();
  await end();
});

test("every open review of the same helper ends with the parent", async (t) => {
  const { app, begin, server } = await agent(t);
  const { call, run, end, write } = await begin();
  await call("delegate", tasksOf("pause"));
  const { helper } = run.helpers[0];
  const review = () => call("review_helper", { helper: 1, model: GPT });
  const active = () => [...app.runs.running.values()].filter(r => r.review && r.session);
  const first = review();
  await until(() => active().length === 1);
  await write({ id: run.chat, request: run.request }, "One more");
  assert.match(await first, /A message arrived/);
  assert.match(await call("message_helper", { helper: 1, message: "pause again" }), /goes on/);
  await call("wait_for_helpers");
  const second = review();
  second.catch(() => {});
  await until(() => active().length === 2);
  const readings = active();
  app.runs.stop(run.chat, run.request);
  try {
    assert.ok(readings.every(r => r.stopping === "cancelled"));
  } finally {
    for (const r of readings) if (!r.stopping) app.runs.stop(r.chat, r.request);
  }
  await end();
  assert.deepEqual((await saved(server, helper.id)).map(t => t.agent_review.status), ["cancelled", "cancelled"]);
});

test("helper review and replacement history agree about who sent each instruction", async (t) => {
  const { app, by, call, drivers, helpers, write, all, end } = await team(t, ["command slow", "hush"], { pace: 10 });
  const [first, other] = helpers;
  assert.match(await by(2)("message_helper", { helper: 1, message: "From my peer" }), /has the message/);
  assert.match(await call("message_helper", { helper: 1, message: "From my parent" }), /has the message/);
  assert.equal((await write(first, "From the person")).status, 200);
  app.runs.stop(other.id, other.request);
  await all;
  assert.match(await call("review_helper", { helper: 1, model: GPT }), /Reviewed by/);
  const { work } = JSON.parse(drivers.chatgpt.log.find(r => r.review).text);
  const savedWork = WorkLog.of(app.store.turn(first.id, 1), "").entries.map(e => shownEntry(e));
  for (const log of [work, savedWork]) {
    assert.deepEqual(log.filter(e => e.user_added).map(e => e.user_added), ["From the person"]);
    assert.ok(log.some(e => /Part 2.*From my peer/.test(e.app_note)));
    assert.ok(log.some(e => /main agent.*From my parent/.test(e.app_note)));
  }
  assert.match(await call("message_helper", { helper: 1, message: "lost" }), /goes on/);
  await call("wait_for_helpers");
  const prompt = drivers.claude.log.at(-1).text;
  assert.match(prompt, /Part 2.*From my peer/);
  assert.match(prompt, /main agent.*From my parent/);
  assert.match(prompt, /Person, while it was being answered: From the person/);
  await end();
});

test("a helper reads what another wrote as such, and nobody takes it for the person's", async (t) => {
  const { app, answer, by, helpers, all, end } = await team(t, ["slow", "hush"], { pace: 20 });
  assert.equal(await by(2)("message_helper", { helper: 1, message: "Look at a.txt" }), "Helper 1 has the message.");
  await until(() => app.runs.running.get(helpers[0].id)?.turn.agent_activity.some((item) => item.from_helper));
  const { text, from_agent, from_user, from_helper } = app.runs.running.get(helpers[0].id).turn.agent_activity.find((item) => item.from_helper);
  assert.deepEqual([text, from_agent, from_user, from_helper], ["Look at a.txt", true, undefined, "Part 2"]);
  await until(() => states(answer)[0][0] === "done");
  assert.equal(await by(2)("message_helper", { helper: 1, message: "One more" }), "REFUSED Helper 1 is over and cannot be told anything.");
  assert.equal(app.store.get(helpers[0].id).turn_count, 1, "a helper never wakes another one");
  assert.match(await by(2)("helpers_at_work"), /1\. Part 1 \(Claude Opus\), over\. Task: slow Result: Hello 0 /);
  app.runs.stop(helpers[1].id, helpers[1].request);
  await all;
  await end();
});

test("two that answer each other for ever come to an end", async (t) => {
  const { by, end } = await team(t, ["hush", "hush"]);
  const sent = [0, 0];
  for (let i = 0; i < 3 * MOST_MESSAGES; i += 1) for (const me of [0, 1]) if ((await by(me + 1)("message_helper", { helper: 2 - me, message: `${i}` })).endsWith("has the message.")) sent[me] += 1;
  assert.deepEqual(sent, [MOST_MESSAGES, MOST_MESSAGES]);
  // Many calls at once do not get around it either.
  assert.match(await by(1)("message_helper", { helper: 2, message: "x" }), /^REFUSED You have sent 20 messages/);
  const turn = await end();
  assert.deepEqual(turn.agent_activity.filter((item) => item.messages).map(({ messages }) => messages.length), [20, 20], "all of them can be read");
});

test("the person can still write to a helper others have written much to, and stop it", async (t) => {
  const { by, write, helpers, end, app } = await team(t, ["hush", "hush"]);
  for (let i = 0; i < MOST_MESSAGES; i += 1) await by(1)("message_helper", { helper: 2, message: `${i}` });
  assert.equal((await write(helpers[1], "listen to me")).status, 200);
  app.runs.stop(helpers[1].id, helpers[1].request);
  await until(() => !app.runs.running.has(helpers[1].id));
  assert.match(await by(1)("message_helper", { helper: 2, message: "x" }), /^REFUSED/);
  await end();
});

test("taken back, the wish ends the writing at once, also for those at work", async (t) => {
  const { app, chat, by, call, end, drivers } = await team(t, ["hush", "hush"]);
  assert.match(await call("delegate", { ...tasksOf("hi"), together: false }), /^3\. .*: done/);
  assert.equal(app.store.get(chat).helping, undefined);
  assert.equal(drivers.claude.log.at(-1).text, "hi");
  assert.equal(await by(1)("message_helper", { helper: 2, message: "x" }), "REFUSED The person no longer wants the helpers to write to each other.");
  await end();
});

test("the wish and the messages outlive a hard end, and nothing begins by itself", async (t) => {
  const { app, server, home, chat, by, answer } = await team(t, ["hush", "hush"]);
  await by(1)("message_helper", { helper: 2, message: "before the end" });
  for (const run of app.runs.running.values()) app.runs.saveNow(run);
  const kept = path.join(home, "kept");
  fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
  await app.stop();
  fs.rmSync(path.join(home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(home, "accounts"));
  const next = await computer(t, { server, home, pace: 5 });
  await answer.finish();
  const [turn] = await saved(server, chat);
  assert.deepEqual([turn.status, items(turn)[0].helpers.map(({ state, wakes }) => [state, wakes])], ["failed", [["failed", undefined], ["failed", undefined]]]);
  assert.equal(turn.agent_activity.find((item) => item.messages).messages[0].text, "before the end");
  await sleep(50);
  assert.equal(next.drivers.claude.log.length, 0);
  const again = await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([["message_helper", { helper: 1, message: "hi" }], ["wait_for_helpers", {}]])}`, { resume: true, turn: turn.id }));
  assert.match(last(again).data.response, /^Helper 1 goes on\.\n1\. Part 1 .*: done/);
  const goesOn = (await saved(server, chat)).at(-1).agent_activity.filter((item) => item.messages || item.helpers);
  assert.deepEqual(goesOn.slice(-2).map((item) => item.messages?.map(({ from, text }) => [from, text]) || item.name), [[[0, "hi"]], "delegate"], "what wakes a helper stands before it is at work again");
  assert.match(next.drivers.claude.log[1].text, /\[You are helper 1\. .*The others, as you begin:\n2\. Part 2 .*, over, without a result\. Task: hush/);
});

test("the parent knows a helper missed the person's message and the saved turn keeps it", async (t) => {
  const { begin, server } = await agent(t, { pace: 10 });
  const { answer, call, end, write } = await begin();
  const delegated = call("delegate", tasksOf("slow deaf"));
  await until(() => states(answer)[0]?.[0] === "running");
  const [helper] = [...live(answer).values()][0].helpers;
  assert.equal((await write(helper, "And December?")).status, 200);
  assert.match(await delegated, /done\. It finished before reading a message from the person/);
  const [turn] = await saved(server, helper.id);
  assert.deepEqual(turn.unread_notes, [{ id: NOTE, text: "And December?" }]);
  await end();
});

test("a resumed answer learns which instructions the helper missed before its report", async (t) => {
  const { run, helpers, call, end, drivers, begin, write } = await team(t, ["slow deaf", "hush"], { pace: 10 });
  assert.equal((await write(helpers[0], "December?")).status, 200);
  assert.match(await call("message_helper", { helper: 1, message: "Include Paris" }), /has the message/);
  await until(() => run.helpers[0].helper.state === "done");
  const turn = await end();
  const again = await begin("hush", { resume: true, turn: turn.id });
  const prompt = drivers.claude.log.at(-1).text;
  assert.match(prompt, /finished before reading a message from the person/);
  assert.match(prompt, /finished before reading a message from you/);
  await again.end();
});

test("a missed instruction is reported even when the person reopens the helper before its report", async (t) => {
  const { begin, app } = await agent(t, { pace: 10 });
  const { answer, call, end, write } = await begin();
  const delegated = call("delegate", tasksOf("slow deaf", "hush"));
  await until(() => states(answer)[0]?.[0] === "running");
  const [first, other] = [...live(answer).values()][0].helpers;
  assert.equal((await write(first, "Also check December")).status, 200);
  assert.equal(await call("message_helper", { helper: 1, message: "Include Paris" }), "Helper 1 has the message.");
  await until(() => states(answer)[0][0] === "done");
  assert.equal((await write(first, "What about January?", "abcdef012345")).status, 200);
  await until(() => states(answer)[1]?.[0] === "done");
  app.runs.stop(other.id, other.request);
  const report = await delegated;
  assert.match(report, /finished before reading a message from the person/);
  assert.match(report, /finished before reading a message from you/);
  assert.equal(await call("message_helper", { helper: 1, message: "More" }), "Helper 1 goes on.");
  assert.doesNotMatch(await call("wait_for_helpers"), /finished before reading/);
  await end();
});

test("send now follows the redirected note while the helper is still working", async t => {
  const { app, server, begin } = await agent(t);
  const { answer, call, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const [original] = [...live(answer).values()][0].helpers;
  const { id, request } = original;
  await call("message_helper", { helper: 1, message: "hush" });
  await until(() => app.runs.running.get(id)?.session);
  assert.equal((await write(original, "mark the station")).status, 200);
  const now = await server.ask("POST", `/agent/chats/${id}/requests/${request}/notes/${NOTE}/now`, {});
  assert.equal(now.json.status, "now");
  await until(() => states(answer)[1]?.[0] === "done");
  const read = app.store.turn(id, 2).agent_activity.filter(item => item.from_user);
  assert.deepEqual(read.map(item => item.text), ["mark the station"]);
  await end();
});

for (const mode of ["forwarded", "woken", "unread"]) {
  test(`the ${mode} helper message keeps its receipt after the parent ends and Connect restarts`, async t => {
    const { app, server, home, begin } = await agent(t, { pace: 8 });
    const { answer, call, end, write } = await begin();
    await call("delegate", tasksOf("hi"));
    const [original] = [...live(answer).values()][0].helpers;
    const { id, request } = original;
    if (mode !== "woken") {
      await call("message_helper", { helper: 1, message: mode === "unread" ? "deaf slow" : "slow" });
      await until(() => states(answer)[1]?.[0] === "running");
    }
    const text = "mark the station";
    assert.equal((await write(original, text)).status, 200);
    await until(() => states(answer)[1]?.[0] === "done");
    await end();
    await app.stop();
    const next = await computer(t, { server, home });
    const back = () => server.ask("DELETE", `/agent/chats/${id}/requests/${request}/notes/${NOTE}`);
    if (mode === "unread") {
      assert.equal((await back()).status, 200);
      assert.equal(next.app.store.turn(id, 2).unread_notes, undefined);
    } else {
      assert.equal((await write(original, text)).status, 200);
      assert.equal((await write(original, "different text")).status, 409);
      assert.equal((await back()).json.code, "note_read");
    }
    assert.equal(next.app.store.get(id).turn_count, 2);
    assert.equal(next.drivers.claude.log.length, 0);
  });
}

test("the helper window catches up to the new request before retrying the message that woke it", async t => {
  const { app, begin } = await agent(t);
  const { answer, call, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const [original] = [...live(answer).values()][0].helpers;
  assert.equal((await write(original, "hush")).status, 200);
  const child = await until(() => app.runs.running.get(original.id)?.session && app.runs.running.get(original.id));
  const current = { id: original.id, request: child.request };
  assert.equal((await write(current, "hush")).status, 200);
  assert.equal((await write(current, "a different instruction")).status, 409);
  assert.equal(child.notes.size, 0);
  assert.equal(child.turn.asked_note_id, NOTE);
  await end();
});

test("two windows can retry two identical messages without losing or repeating either one", async t => {
  const { app, begin, home, server } = await agent(t);
  const { answer, call, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const [original] = [...live(answer).values()][0].helpers;
  const { id } = original, second = "aabbccddeeff";
  const send = async (target, key) => (await write(target, "hush", key)).status;
  assert.deepEqual(await Promise.all([send(original, NOTE), send(original, NOTE)]), [200, 200]);
  const child = await until(() => app.runs.running.get(id)?.session && app.runs.running.get(id));
  const current = { id, request: child.request };
  assert.equal(child.turn.asked_note_id, NOTE);
  assert.equal(await send(current, NOTE), 200);
  assert.equal(child.notes.size, 0);
  assert.deepEqual(await Promise.all([send(original, second), send(current, second)]), [200, 200]);
  assert.deepEqual([...child.notes.keys()], [second]);
  assert.equal(child.session.notes.filter(note => note.text === "hush").length, 1);
  await end();
  await app.stop();
  const next = await computer(t, { server, home });
  for (const target of [current, original]) {
    for (const key of [NOTE, second]) assert.equal(await send(target, key), 200);
  }
  assert.equal(next.app.store.get(id).turn_count, 2);
  assert.equal(next.drivers.claude.log.length, 0);
});

test("forwarded notes follow their attempt through withdrawal, replacement, Stop and a late retry", async (t) => {
  const { begin, app, server } = await agent(t);
  const { run, call, write, end } = await begin();
  await call("delegate", tasksOf("hi"));
  const old = run.helpers[0].helper;
  assert.equal((await write(old, "choose hush")).status, 200);
  const current = run.helpers[0].helper;
  await until(() => current.waiting);
  const { running } = (await server.ask("GET", `/bookmarks/${old.id}/conversation`)).json;
  assert.deepEqual([running.asked_note_id, running.hold.ask], [NOTE, "choice"]);
  assert.equal((await write(current, "choose hush")).status, 200);
  assert.equal(app.runs.running.get(old.id).notes.size, 0, "a retry of the wake-up is not another note");
  const note = "aaaaaaaaaaaa";
  assert.equal((await write(old, "first", note)).status, 200);
  const path = `/agent/chats/${old.id}/requests/${old.request}/notes/${note}`;
  assert.equal((await server.ask("DELETE", path)).json.status, "withdrawn");
  assert.equal(app.runs.running.get(old.id).notes.size, 0);
  assert.equal((await write(old, "instead", "bbbbbbbbbbbb")).status, 200);
  const wait = call("wait_for_helpers");
  await until(() => run.waits.size === 1);
  await call("stop_helper", { helper: 1 });
  assert.match(await wait, /failed: stopped by you/);
  assert.equal((await write(old, "first", note)).status, 409);
  assert.equal((await write(old, "new task", "cccccccccccc")).status, 409);
  assert.equal(app.store.get(old.id).turn_count, 2);
  const turn = app.store.turn(old.id, 2);
  assert.equal(turn.asked_note_id, NOTE);
  assert.equal(current.waiting, undefined);
  assert.deepEqual(turn.unread_notes, [{ id: "bbbbbbbbbbbb", text: "instead" }]);
  assert.equal(run.helping, 0);
  await end();
});

for (const [provider, model] of [["claude", OPUS], ["chatgpt", GPT]]) {
  test(`notes spanning dispatch reach the helper in order at its first sign of work (${provider})`, async (t) => {
    const { app, begin, drivers } = await agent(t);
    const { run, call, write, end } = await begin();
    const before = Promise.withResolvers(), after = Promise.withResolvers();
    t.after(() => { before.resolve(); after.resolve(); });
    let child;
    const open = drivers[provider].open.bind(drivers[provider]);
    drivers[provider].open = async (options) => {
      const session = await open(options);
      session.ask = async (text, emit, given) => {
        child = session;
        await before.promise;
        const refused = await given.begin();
        if (refused) return refused;
        await after.promise;
        emit({ k: "text", text: "Ready" });
        return { k: "done", text: "Ready", session: session.id };
      };
      return session;
    };
    const delegation = call("delegate", tasksOf({ task: "hi", model }));
    await until(() => child);
    const { helper } = run.helpers[0];
    const attempt = app.runs.running.get(helper.id);
    assert.equal((await write(helper, "first")).status, 200);
    assert.equal(child.notes.length, 0);
    before.resolve();
    await until(() => attempt.sentAt);
    const second = "aaaaaaaaaaaa";
    assert.equal((await write(helper, "second", second)).status, 200);
    assert.equal(await app.runs.hurry(helper.id, second), false);
    assert.equal(child.notes.length, 0);
    assert.deepEqual(app.store.turn(helper.id, 1).unread_notes.map(note => note.text), ["first", "second"]);
    after.resolve();
    await delegation;
    await end();
    assert.deepEqual(child.notes.map(({ text }) => text), ["first", "second"]);
  });
}

test("a withdrawal racing a helper restart never confirms taking back the question that starts it", async t => {
  const { app, server, begin } = await agent(t);
  const { answer, call, end, write } = await begin();
  await call("delegate", tasksOf("hi"));
  const [original] = [...live(answer).values()][0].helpers;
  const { id, request } = original;
  const release = Promise.withResolvers();
  app.runs.helpers.left = () => release.promise;
  const starts = write(original, "hush");
  await until(() => Boolean(app.runs.helpers.of(id).one.waking));
  const back = app.runs.withdraw(id, request, NOTE);
  release.resolve();
  assert.equal((await starts).status, 200);
  assert.equal(await back, false);
  assert.equal((await server.ask("DELETE", `/agent/chats/${id}/requests/${request}/notes/${NOTE}`)).json.code, "note_read");
  await end();
});

for (const stale of ["sender", "reader"]) {
  test(`withdrawal across helper windows with a stale ${stale} also covers a delayed retry`, async t => {
    const { app, server, begin } = await agent(t);
    const { answer, call, end, write } = await begin();
    await call("delegate", tasksOf("hi"));
    const [original] = [...live(answer).values()][0].helpers;
    const { id } = original;
    await call("message_helper", { helper: 1, message: "hush" });
    const child = await until(() => app.runs.running.get(id)?.session && app.runs.running.get(id));
    const current = { id, request: child.request };
    const [sender, reader] = stale === "sender" ? [original, current] : [current, original];
    assert.equal((await write(sender, "ignore the station")).status, 200);
    assert.equal((await server.ask("DELETE", `/agent/chats/${id}/requests/${reader.request}/notes/${NOTE}`)).status, 200);
    assert.equal(child.session.notes.length, 0);
    assert.equal((await write(sender, "ignore the station")).status, 409);
    assert.equal(child.notes.size, 0);
    await end();
  });
}

test("a missing final record is named on resume and does not silently restart the helper", async (t) => {
  const { app, server, chat, drivers, begin } = await agent(t);
  const { run, call, end } = await begin();
  await call("delegate", tasksOf("hi"));
  const turn = await end();
  const { id } = run.helpers[0].helper;
  fs.writeFileSync(app.store.turnFile(id, 1), "{");
  const use = 'use [["message_helper",{"helper":1,"message":"again"}],["wait_for_helpers",{}]]';
  const { data } = last(await server.ask("POST", "/agent", question(chat, use, { resume: true, turn: turn.id })));
  assert.match(drivers.claude.log.at(-1).text, /1\. Part 1 .*: cut off: The result of this attempt is unavailable/);
  assert.match(data.response, /REFUSED The result of this attempt is unavailable/);
  assert.equal(app.store.get(id).turn_count, 1);
  assert.ok(app.runs.idle);
});

test("overlapping waits return each result once even when a message releases both", async (t) => {
  const { begin, app } = await agent(t);
  const { run, call, write, end } = await begin();
  const first = call("delegate", tasksOf("hi", "hush"));
  await until(() => run.helpers[0]?.helper.state === "done");
  const second = call("wait_for_helpers");
  await until(() => run.waits.size === 2);
  await write({ id: run.chat, request: run.request }, "check both");
  const early = (await Promise.all([first, second])).join("\n");
  assert.equal(early.match(/Hello from the fake plan/g)?.length, 1);
  const { id, request } = run.helpers[1].helper;
  const waiting = call("wait_for_helpers");
  await until(() => run.waits.size === 1);
  app.runs.stop(id, request, "provider_error");
  assert.match(await waiting, /^2\. Part 2 .*: failed:/);
  assert.equal(run.helping, 0);
  await end();
});

function failFinalWrite(app, task) {
  const write = app.store.write.bind(app.store);
  let failed = false;
  app.store.write = (file, value) => {
    if (!failed && value.question === task && value.status === "completed") {
      failed = true;
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    }
    write(file, value);
  };
}

test("a completed report saved with a disk error is recalled only once across two interruptions", async (t) => {
  const { begin, app, server, chat, drivers } = await agent(t);
  const { run, call, end } = await begin();
  failFinalWrite(app, "recall");
  const delegation = call("delegate", tasksOf("recall", "hush")).catch(() => {});
  await until(() => run.helpers[0]?.helper.code === "disk_full");
  const cut = await end();
  await delegation;
  const again = await begin("hush", { resume: true, turn: cut.id });
  assert.equal(drivers.claude.log.at(-1).text.match(/Told: nothing/g)?.length, 1);
  const second = await again.end();
  await server.ask("POST", "/agent", question(chat, "continue", { resume: true, turn: second.id }));
  assert.doesNotMatch(drivers.claude.log.at(-1).text, /Told: nothing/);
});

test("a failed final write preserves the completed text with its failure and frees the wait", async (t) => {
  const { begin, app, chat } = await agent(t);
  const { run, call, end } = await begin();
  failFinalWrite(app, "third");
  const report = await call("delegate", tasksOf("hi", "crash", "third"));
  assert.match(report, /1\. Part 1 .*: done\n\nHello from the fake plan/);
  assert.match(report, /2\. Part 2 .*: failed: The provider reported an error/);
  assert.match(report, /3\. Part 3 .*: failed: There is no space left.*\n\n\[Incomplete helper response\]\nHello from the fake plan/);
  assert.deepEqual(run.helpers.map(({ helper }) => helper.code), ["", "provider_error", "disk_full"]);
  assert.deepEqual([run.waits.size, run.helping, app.store.children(chat).length], [0, 0, 3]);
  assert.equal(await call("wait_for_helpers"), "No helper is at work, and every result has been returned.");
  await end();
});

for (const held of [true, false]) {
  test(`an interruption after a partial report, continuing ${held ? "with" : "without"} the provider record`, async (t) => {
    const { app, server, chat, drivers, begin } = await agent(t);
    const { run, call, write, end } = await begin();
    const delegation = call("delegate", tasksOf("hi", "hush"));
    await until(() => run.helpers[0]?.helper.state === "done" && app.runs.running.get(run.helpers[1]?.helper.id)?.turn.assistant_response);
    await write({ id: chat, request: run.request }, "check both");
    assert.match(await delegation, /1\. Part 1 .*: done\n\nHello from the fake plan\.\n--\n2\. Part 2 .*: still at work/);
    const second = run.helpers[1].helper;
    await write(second, "second");
    await app.runs.hurry(second.id, NOTE);
    await until(() => second.state === "done");
    const turn = await end();
    const use = `use ${JSON.stringify([["wait_for_helpers", {}], ["wait_for_helpers", { recover: 1 }], ["wait_for_helpers", { recover: 1 }]])}`;
    const { data } = last(await server.ask("POST", "/agent", question(chat, use, { resume: true, turn: turn.id, model_id: held ? OPUS : GPT })));
    const asked = (held ? drivers.claude : drivers.chatgpt).log.at(-1);
    assert.equal(Boolean(asked.session), held);
    assert.equal(asked.text.includes("Hello from the fake plan."), !held);
    assert.match(asked.text, /2\. Part 2 .*: done\n\nHello \[second\] from the fake plan/);
    if (held) assert.match(asked.text, /sent.*receipt unconfirmed/);
    assert.equal((data.response.match(/1\. Part 1 .*: done\n\nHello from the fake plan/g) || []).length, held ? 1 : 0);
    assert.doesNotMatch(data.response, /\[second\]/);
    assert.deepEqual(app.store.children(chat).map(child => child.turn_count), [1, 1]);
  });
}

for (const why of ["abandoned", "paused"]) {
  test(`an early report ${why} while the person's words go first leaves the result untold`, async (t) => {
    const { begin, app } = await agent(t);
    const { run, end } = await begin();
    const gone = new AbortController();
    const { helpers } = app.runs;
    const delegation = helpers.call(run.entry, "delegate", tasksOf("hi", "hush"), gone.signal);
    await until(() => run.helpers[0]?.helper.state === "done");
    helpers.written(run);
    await Promise.resolve();
    if (why === "abandoned") gone.abort();
    else run.pause({ kind: "safety", reason: "check" });
    assert.equal((await delegation).failed, true);
    assert.equal(run.helpers[0].told, false);
    assert.equal(run.helpers[0].helper.report, undefined);
    await end();
  });
}

test("resuming after both rounds finished includes each unreported result once", async (t) => {
  const { begin, server, chat, drivers } = await agent(t);
  const { run, call, write, end } = await begin();
  const delegation = call("delegate", tasksOf("recall", "hush")).catch(() => {});
  await until(() => run.helpers[0]?.helper.state === "done");
  assert.equal((await write(run.helpers[0].helper, "second round")).status, 200);
  await until(() => run.helpers[0].helper.state === "done");
  const turn = await end();
  await delegation;
  const result = await server.ask("POST", "/agent", question(chat, 'use [["wait_for_helpers",{}]]', { resume: true, turn: turn.id }));
  const prompt = drivers.claude.log.at(-1).text;
  assert.match(prompt, /Told: nothing.*\n\n\[After what the person wrote to it then:\]\n\nHello from the fake plan/);
  assert.equal(prompt.match(/Told: nothing/g).length, 1);
  assert.match(last(result).data.response, /^No helper is at work, and every result has been returned\./);
});

test("an abandoned message leaves the earlier result for the pending delegation", async (t) => {
  const { begin, app, server, drivers } = await agent(t);
  const { run, call, write, end } = await begin();
  const delegation = call("delegate", tasksOf("recall", "hush"));
  await until(() => run.helpers[0]?.helper.state === "done");
  const gone = new AbortController();
  const message = app.runs.helpers.call(run.entry, "message_helper", { helper: 1, message: "more" }, gone.signal);
  gone.abort();
  assert.equal((await message).failed, true);
  await until(() => run.helpers[0].helper.state === "done");
  await write({ id: run.chat, request: run.request }, "status?");
  assert.equal((await delegation).match(/Told: nothing/g)?.length, 1);
  const rounds = items(app.store.turn(run.chat, run.turn.position)).map(({ helpers }) => helpers[0]);
  assert.deepEqual(rounds.map(({ told, report }) => [told, report]), [[true, "sent"], [true, "sent"]]);
  await call("stop_helper", { helper: 2 });
  assert.doesNotMatch(await call("wait_for_helpers"), /Told: nothing/);
  const turn = await end();
  await server.ask("POST", "/agent", question(run.chat, "continue", { resume: true, turn: turn.id }));
  assert.doesNotMatch(drivers.claude.log.at(-1).text, /Told: nothing/);
});

for (const model_id of [OPUS, GPT]) {
  const other = model_id === GPT ? OPUS : GPT;
  for (const restore of [model_id, other]) {
    test(`two prepared rounds survive together (${model_id} to ${restore})`, async (t) => {
      const { begin, server, chat, drivers, app } = await agent(t);
      const { run, call, write, end } = await begin("hush", { model_id });
      const helpers = app.runs.helpers;
      const report = helpers.report.bind(helpers);
      // The response disappears before the socket reports a successful write.
      helpers.report = async (...args) => {
        const { parts, failed } = await report(...args);
        return { parts, failed };
      };
      const delegation = call("delegate", tasksOf("recall", "hush"));
      await until(() => run.helpers[0]?.helper.state === "done");
      assert.equal((await write(run.helpers[0].helper, "pictured RESULT-B")).status, 200);
      await until(() => run.helpers[0].helper.state === "done");
      await call("stop_helper", { helper: 2 });
      await delegation;
      const cut = await end();
      const recover = ["wait_for_helpers", { recover: 1 }];
      const answer = await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify([recover, recover])}`, { resume: true, turn: cut.id, model_id: restore }));
      const prompt = (restore === GPT ? drivers.chatgpt : drivers.claude).log.at(-1).text;
      const response = last(answer).data.response;
      const fromRecord = restore === model_id;
      if (fromRecord) assert.match(prompt, /report prepared, receipt unconfirmed/);
      assert.match(fromRecord ? response : prompt, /Told: nothing[^]*RESULT-B/);
      assert.equal((prompt + response).match(/Told: nothing/g)?.length, 1);
      assert.equal((prompt + response).match(/RESULT-B/g)?.length, 1);
      assert.equal(app.store.get(run.helpers[0].helper.id).turn_count, 2);
    });
  }

  test(`the first report is still due after another round in a different plan and back to ${model_id}`, async (t) => {
    const { begin, server, chat, drivers } = await agent(t);
    const first = await begin("hush", { model_id });
    const waiting = first.call("delegate", tasksOf("recall", "hush")).catch(() => {});
    await until(() => first.run.helpers[0]?.helper.state === "done");
    const cut = await first.end();
    await waiting;
    const second = await begin("hush", { resume: true, turn: cut.id, model_id: other });
    assert.match((other === GPT ? drivers.chatgpt : drivers.claude).log.at(-1).text, /Told: nothing/);
    assert.match(await second.call("message_helper", { helper: 1, message: "pictured RESULT-B" }), /goes on/);
    await until(() => second.run.helpers[0].helper.state === "done");
    const next = await second.end();
    await server.ask("POST", "/agent", question(chat, "Continue", { resume: true, turn: next.id, model_id }));
    const prompt = (model_id === GPT ? drivers.chatgpt : drivers.claude).log.at(-1).text;
    assert.equal(prompt.match(/Told: nothing/g)?.length, 1, prompt);
    assert.equal(prompt.match(/RESULT-B/g)?.length, 1);
  });
}

test("a stopped follow-up leaves its prepared first report available without reopening the helper", async (t) => {
  const { begin, server, chat, drivers, app } = await agent(t);
  const { run, call, end } = await begin();
  await call("delegate", tasksOf("recall"));
  assert.match(await call("message_helper", { helper: 1, message: "hush" }), /goes on/);
  const { id } = run.helpers[0].helper;
  await call("stop_helper", { helper: 1 });
  await until(() => run.helpers[0].helper.code === "cancelled");
  const cut = await end();
  await server.ask("POST", "/agent", question(chat, "continue", { resume: true, turn: cut.id, model_id: GPT }));
  const prompt = drivers.chatgpt.log.at(-1).text;
  assert.equal(prompt.match(/Told: nothing/g)?.length, 1, prompt);
  assert.match(prompt, /This helper was stopped/);
  assert.equal(app.store.get(id).turn_count, 2);
});

test("a message during the continuation leaves the previous report available for recovery", async (t) => {
  const { begin, drivers } = await agent(t);
  const first = await begin();
  await first.call("delegate", tasksOf("recall"));
  const cut = await first.end();
  const next = await begin("hush", { resume: true, turn: cut.id });
  assert.match(drivers.claude.log.at(-1).text, /receipt unconfirmed/);
  assert.match(await next.call("message_helper", { helper: 1, message: "pictured RESULT-B" }), /goes on/);
  assert.match(await next.call("wait_for_helpers", { recover: 1 }), /Told: nothing/);
  assert.match(await next.call("wait_for_helpers"), /RESULT-B/);
  assert.doesNotMatch(await next.call("wait_for_helpers", { recover: 1 }), /Told: nothing/);
  await next.end();
});

for (const model_id of [OPUS, GPT]) {
  for (const stop of [false, true]) {
    test(`an earlier report with a disk error survives a ${stop ? "stopped" : "completed"} follow-up after ${model_id}`, async (t) => {
      const { begin, app, server, chat, drivers } = await agent(t);
      const { run, call, write, end } = await begin("hush", { model_id });
      failFinalWrite(app, "recall");
      const delegation = call("delegate", tasksOf("recall", "hush")).catch(() => {});
      await until(() => run.helpers[0]?.helper.code === "disk_full");
      assert.equal((await write(run.helpers[0].helper, stop ? "hush" : "pictured RESULT-B")).status, 200);
      if (stop) await call("stop_helper", { helper: 1 });
      await until(() => stop ? run.helpers[0].helper.code === "cancelled" : run.helpers[0].helper.state === "done");
      const cut = await end();
      await delegation;
      const restore = model_id === GPT ? OPUS : GPT;
      await server.ask("POST", "/agent", question(chat, "continue", { resume: true, turn: cut.id, model_id: restore }));
      const prompt = (restore === GPT ? drivers.chatgpt : drivers.claude).log.at(-1).text;
      assert.match(prompt, /\[Incomplete helper response\]\nTold: nothing/);
      assert.equal(prompt.match(/Told: nothing/g)?.length, 1);
      if (stop) assert.match(prompt, /This helper was stopped/);
      else assert.equal(prompt.match(/RESULT-B/g)?.length, 1);
    });
  }
}

test("a resumed helper's refusal belongs to the account that received it", async t => {
  const { app, begin, drivers } = await agent(t);
  const first = await begin();
  await first.call("delegate", tasksOf({ task: "limit", model: GPT }));
  assert.equal(first.run.helpers[0].helper.code, "limit_reached");
  const cut = await first.end();
  const driver = drivers.chatgpt;
  const found = await driver.look();
  driver.look = async () => ({ ...found, owner: "second-workspace" });
  await app.providers.refresh("chatgpt");
  assert.equal(app.providers.usedUp("chatgpt"), false);
  const next = await begin("hush", { resume: true, turn: cut.id });
  assert.equal(await next.call("message_helper", { helper: 1, message: "continue" }), "Helper 1 goes on.");
  await next.call("wait_for_helpers");
  await next.end();
});
