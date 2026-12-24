/** Models of consens as helpers: named for one answer, run by the server, shown and stopped like any other helper. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { reasonOf } from "../../connect/consens_helpers.mjs";
import { publicTurn } from "../../connect/frames.mjs";
import { Helpers } from "../../connect/helpers.mjs";
import { Browser } from "./browser.mjs";
import { FakeServer, computer, frames, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const PRO = { model_id: "consens:gemini-pro", label: "Gemini 3 Pro", family: "Gemini" };
const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
const hand = (...tasks) => `delegate ${JSON.stringify(tasks.map((task, index) => ({ title: `Part ${index + 1}`, model: PRO.model_id, ...(typeof task === "string" ? { task } : task) })))}`;
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.name === "delegate")?.data;

/** The server's side of it: what it was told, and the words the test puts in its mouth. */
async function setup(t, { greeting = { consens_helpers: true }, ...options } = {}) {
  const server = await FakeServer.open(t, { greeting });
  const made = await computer(t, { server, ...options });
  const told = (kind) => server.said.filter((message) => message.t === kind);
  const ask = async (text, more = {}) => {
    const chat = await newChat(server);
    const body = question(chat, text, { consens_models: [PRO], ...more });
    return { chat, body, answer: server.request("POST", "/agent", body) };
  };
  const end = (id, said) => server.tell({ t: "helper_end", id, text: "Both sources agree.", cut: false, sources: [], ...said });
  return { ...made, told, ask, end };
}

test("a named model works at consens and its text comes back like any helper's", async (t) => {
  const { server, app, drivers, told, ask, end } = await setup(t);
  assert.equal(server.hellos[0].consens_helpers, true);
  const { chat, body, answer } = await ask(hand("Check the sources."), { timezone: "Europe/Berlin" });
  const [begun] = await until(() => told("helper_start").length && told("helper_start"));
  const [helper] = await until(() => live(answer)?.helpers);
  assert.deepEqual(begun, { t: "helper_start", id: helper.id, run: body.client_request_id, model: "gemini-pro", task: "Check the sources.", timezone: "Europe/Berlin" });
  assert.deepEqual([helper.provider, helper.label, helper.family, helper.state], ["consens", "Gemini 3 Pro", "Gemini", "running"]);
  assert.equal(app.runs.active.length, 1, "it takes no place here");

  server.tell({ t: "helper_step", id: helper.id, thoughts: [{ id: "r", text: "**Reading both sources**\n\nThe first one is older. " }] });
  await until(() => live(answer).helpers[0].step?.text === "Reading both sources" || live(answer).helpers[0].step?.text === "The first one is older.");
  const reader = server.request("GET", `/agent/chats/${helper.id}/live?request_id=${helper.request}&after=0`);
  server.tell({ t: "helper_step", id: helper.id, text: "Both " });
  server.tell({ t: "helper_step", id: helper.id, text: "sources agree, I think." });
  await reader.finish();
  await until(() => app.runs.running.get(helper.id).turn.assistant_response === "Both sources agree, I think.");
  assert.equal((await conversation(server, helper.id)).running.question, "Check the sources.");
  end(helper.id, { sources: [{ url: "https://example.org/a", title: "A" }] });

  const { data } = last(await answer.finish());
  assert.match(data.response, /^1\. Part 1 \(Gemini 3 Pro\): done\n\nBoth sources agree\.\n/);
  const { turns: [turn] } = await conversation(server, helper.id);
  assert.deepEqual([turn.status, turn.consensus, turn.agent_settings.model_id], ["completed", "Both sources agree.", PRO.model_id]);
  assert.deepEqual(turn.agent_activity.find(({ name }) => name === "web_search").sources, [{ url: "https://example.org/a", title: "A" }]);
  assert.deepEqual([told("helper_got").map(({ id }) => id), told("helper_over").map(({ run }) => run)], [[helper.id], [body.client_request_id]]);
  assert.equal(drivers.claude.log.length + drivers.chatgpt.log.length, 1);
  assert.match(drivers.claude.log[0].text, /\n\n\[Named with @, for helpers of this answer: consens:gemini-pro \(Gemini 3 Pro\)\]$/);
  assert.ok(!(await conversation(server, chat)).turns[0].question.includes("Named with @"));
  await until(() => app.runs.idle);
});

test("beside a project it gets no copy: it has no files of this computer", async (t) => {
  const userHome = tempDir(t);
  const { server, app, told, end } = await setup(t, { userHome });
  const project = path.join(userHome, "Project");
  fs.mkdirSync(project);
  app.access.grant("folder");
  assert.equal(await app.access.addFolder(project), "");
  const browser = await (await Browser.make()).approved(app);
  const line = browser.at(server, { id: app.access.shown("", {}).folders[0].id, access: "folder" });
  let copied = 0;
  app.runs.projects.copy = async () => { copied += 1; return "unreadable"; };
  const answer = line.request("POST", "/agent", question(await newChat(server), hand("x"), { consens_models: [PRO] }));
  const { id } = await until(() => told("helper_start")[0]);
  end(id);
  assert.match(last(await answer.finish()).data.response, /^1\. Part 1 \(Gemini 3 Pro\): done\n\nBoth sources agree\.$/m);
  assert.equal(copied, 0);
});

test("a model nobody named in this message is refused in words and never asked for", async (t) => {
  const { server, told, ask } = await setup(t);
  const { chat, answer } = await ask(hand("x"), { consens_models: [] });
  assert.match(last(await answer.finish()).data.response, /REFUSED "consens:gemini-pro" cannot be used: The person did not name this model with @ in this message\. .*Nothing was started/);
  // Named in the message before counts for that one only.
  const first = server.request("POST", "/agent", question(chat, "hi", { consens_models: [PRO] }));
  await first.finish();
  const second = server.request("POST", "/agent", question(chat, hand("x")));
  assert.match(last(await second.finish()).data.response, /REFUSED "consens:gemini-pro"/);
  assert.deepEqual(told("helper_start"), []);
});

test("a cut line ends nothing: the same helper is asked for again and heard to its end", async (t) => {
  const { server, app, told, ask, end } = await setup(t);
  const { answer, chat } = await ask(hand("x"));
  const { id } = await until(() => told("helper_start")[0]);
  server.tell({ t: "helper_step", id, text: "Both sour" });
  await until(() => app.runs.running.get(id).turn.assistant_response);
  server.cut();
  const again = await until(() => told("helper_start")[1]);
  assert.deepEqual([again.id, again.again, told("helpers").at(-1).ids], [id, true, [id]]);
  assert.equal(answer.done, undefined);
  server.tell({ t: "helper_step", id, text: "Both sources", whole: true });
  await until(() => app.runs.running.get(id).turn.assistant_response === "Both sources");
  server.tell({ t: "helper_step", id, text: "Other words", whole: true });
  await until(() => app.runs.running.get(id).turn.assistant_response === "Other words");
  end(id);
  // The end told twice, as after a line that broke behind it, changes nothing more.
  end(id);
  const turn = await until(async () => (await conversation(server, chat)).turns[0]);
  assert.match(turn.consensus, /Both sources agree\./);
  await until(() => told("helper_got").length === 2);
});

test("a server that began anew or does not know helpers leaves an end, not a second call", async (t) => {
  for (const greeting of [{ consens_helpers: true }, {}]) {
    const { server, app, told, ask, end } = await setup(t);
    const { chat } = await ask(hand("x"));
    const { id } = await until(() => told("helper_start")[0]);
    server.greeting = greeting;
    server.cut();
    if (greeting.consens_helpers) {
      await until(() => told("helper_start")[1]);
      end(id, { text: undefined, code: "interrupted" });
    }
    await until(() => app.runs.idle);
    const { turns: [turn] } = await conversation(server, chat);
    assert.match(turn.consensus, /1\. Part 1 \(Gemini 3 Pro\): failed: The work at consens was cut off by a restart\./);
    assert.equal(turn.agent_activity.find(({ name }) => name === "delegate").helpers[0].code, "interrupted");
  }
});

test("a Stop on the helper, on the answer, or a computer that is removed ends it at consens too", async (t) => {
  const { server, app, told, ask } = await setup(t);
  const one = await ask(hand("x", "y"));
  await until(() => live(one.answer)?.helpers.every(({ state }) => state === "running"));
  const [first, second] = live(one.answer).helpers;
  await server.ask("POST", `/agent/chats/${first.id}/requests/${first.request}/stop`, {});
  await until(() => told("helper_stop").length === 1);
  assert.equal(told("helper_stop")[0].id, first.id);
  assert.deepEqual(live(one.answer).helpers.map(({ state }) => state), ["failed", "running"]);
  await server.ask("POST", `/agent/chats/${one.chat}/requests/${one.body.client_request_id}/stop`, {});
  assert.equal(last(await one.answer.finish()).data.code, "cancelled");
  await until(() => told("helper_stop").length === 2);
  assert.deepEqual([told("helper_stop")[1].id, told("helper_over").length], [second.id, 1]);

  await ask(hand("z"));
  await until(() => told("helper_start").length === 3);
  server.tell({ t: "bye", reason: "revoked" });
  await until(() => app.runs.idle);
});

test("it cannot be told anything, and nobody pretends that it was", async (t) => {
  const { server, app, told, ask } = await setup(t);
  const { chat } = await ask(`use ${JSON.stringify([
    ["delegate", { tasks: [{ title: "A", task: "a", model: PRO.model_id }] }], ["message_helper", { helper: 1, message: "Also the third." }],
    ["stop_helper", { helper: 1 }], ["wait_for_helpers", {}], ["message_helper", { helper: 1, message: "Go on." }]])}`);
  const { id } = await until(() => told("helper_start")[0]);
  const helper = app.runs.running.get(id);
  const refused = await server.ask("POST", `/agent/chats/${id}/requests/${helper.request}/notes`, { text: "Also the third." });
  assert.deepEqual([refused.status, refused.json.code], [409, "not_possible"]);
  assert.equal(helper.turn.unread_notes, undefined);
  // The person writes to the answer: its waiting ends, the helper goes on.
  const run = app.runs.running.get(chat);
  await server.ask("POST", `/agent/chats/${chat}/requests/${run.request}/notes`, { text: "And the third." });
  await until(() => app.runs.idle);
  const { turns: [turn] } = await conversation(server, chat);
  assert.match(turn.consensus, /still at work/);
  assert.match(turn.consensus, /REFUSED Helper 1 works at consens and cannot be told anything\. `stop_helper` ends it\./);
  assert.match(turn.consensus, /failed: stopped by you/);
  assert.match(turn.consensus, /REFUSED Helper 1 was stopped and stays so\./);
});

test("an answer that ended while the line was cut, or with the program, is told to be over", async (t) => {
  const { server, app, home, told, ask } = await setup(t);
  const { chat, body } = await ask(hand("x"));
  await until(() => told("helper_start")[0]);
  const run = app.runs.running.get(chat);
  assert.ok(run.turn.named && !("named" in publicTurn(run.turn)), "the page does not learn of the mark");
  app.store.saveTurn(run.turn);
  const kept = path.join(home, "kept");
  fs.cpSync(path.join(home, "accounts"), kept, { recursive: true });
  const { send } = app.runs.consens;
  app.runs.consens.send = () => false;
  app.runs.stop(chat, run.request);
  await until(() => app.runs.idle);
  assert.deepEqual(told("helper_over"), []);
  app.runs.consens.send = send;
  server.cut();
  await until(() => told("helper_over").length === 1);
  assert.equal(told("helper_over")[0].run, body.client_request_id);
  assert.ok(!("named" in app.store.turn(chat, 1)));
  await app.stop();

  fs.rmSync(path.join(home, "accounts"), { recursive: true });
  fs.renameSync(kept, path.join(home, "accounts"));
  const next = await computer(t, { server, home });
  await until(() => told("helper_over").length === 2);
  assert.equal(told("helper_over")[1].run, body.client_request_id);
  assert.equal(next.app.store.turn(chat, 1).error_code, "interrupted");
  assert.ok(!("named" in next.app.store.turn(chat, 1)));
});

test("why it failed, in consens' words, and an answer that goes on cannot let it go on", async (t) => {
  const { server, app, drivers, told, ask, end } = await setup(t);
  const { chat, answer } = await ask(hand("x", "y"));
  const [one, two] = await until(() => told("helper_start").length === 2 && told("helper_start"));
  end(one.id, { text: undefined, code: "allowance_reached" });
  await until(() => live(answer).helpers[0].state === "failed");
  assert.equal(live(answer).helpers[0].code, "allowance_reached");
  assert.match(reasonOf("consens", "not_allowed"), /no longer allows/, "it was named, so that is not the reason");
  app.runs.stop(chat, app.runs.running.get(chat).request, "provider_error");
  await until(() => app.runs.idle);
  assert.equal(told("helper_stop").at(-1).id, two.id);
  const { turns: [turn] } = await conversation(server, chat);
  assert.equal(turn.agent_failure.resumable, true);
  const next = server.request("POST", "/agent", question(chat, `use ${JSON.stringify([["message_helper", { helper: 1, message: "Go on." }]])}`, { resume: true, turn: turn.id }));
  assert.match(last(await next.finish()).data.response, /REFUSED Helper 1 worked at consens and cannot go on\./);
  const { text } = drivers.claude.log.at(-1);
  assert.match(text, /cut off: The person's daily allowance at consens is used up\.\n/);
  assert.ok(!text.includes("lets it go on"));
});

test("the plans' own sign-out or end leaves consens' helpers alone", async (t) => {
  const { server, app, told, ask, end } = await setup(t);
  const { answer } = await ask(hand("x"));
  const { id } = await until(() => told("helper_start")[0]);
  server.welcome({ providers: ["claude"] });
  await until(() => told("helper_start").length === 2);
  server.tell({ t: "logout", provider: "chatgpt" });
  await sleep(20);
  assert.ok(app.runs.running.has(id));
  end(id, { cut: true });
  assert.match(last(await answer.finish()).data.response, /done \(its output limit cut the end\)\n\nBoth/);
});

test("the tools tell of it only where the server can, as facts and short enough", () => {
  const offers = () => Array.from({ length: 60 }, (_, i) => ({ id: `plan:chatgpt:a-rather-long-model-name-${i}`, label: `A rather long label ${i}` }));
  const tools = (able) => new Helpers({ log() {}, commands: () => false, consens: { able } }, { offers }).tools()[0];
  const { description, inputSchema } = tools(true);
  assert.ok(description.length <= 4096, String(description.length));
  assert.ok(description.includes("no files of this computer") && JSON.stringify(inputSchema).includes("consens:…"));
  assert.ok(!JSON.stringify(tools(false)).includes("consens:"));
});
