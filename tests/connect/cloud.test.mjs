/** The person's cloud computer as a helper: allowed with @Cloud or once on a card, run by the server, with files that land in this chat. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Cloud } from "../../connect/cloud.mjs";
import { reasonOf } from "../../connect/consens_helpers.mjs";
import { Browser } from "./browser.mjs";
import { FakeServer, Sky, computer, frames, newChat, question, tempDir, until } from "./helpers.mjs";

const FILE = "9".repeat(32);
const ORDER = { title: "Book the flight", task: "Book it on example.org." };
const last = (result) => result.frames.at(-1);
const conversation = async (server, chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
const filesOf = async (server, chat) => (await server.ask("GET", `/files/${chat}`)).json.files;
const order = (...orders) => `use ${JSON.stringify((orders.length ? orders : [ORDER]).map((input) => ["use_cloud_computer", input]))}`;
const live = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "activity" && frame.data.name === "delegate")?.data;
const holdOf = (exchange) => frames(exchange.text()).findLast((frame) => frame.type === "hold")?.data.hold;

async function setup(t, { greeting = { consens_helpers: true, consens_cloud: true }, ...options } = {}) {
  const server = await FakeServer.open(t, { greeting });
  const sky = new Sky(server);
  const made = await computer(t, { server, ...options });
  made.app.cloud.again = 5;
  const told = (kind) => server.said.filter((message) => message.t === kind);
  const ask = async (text, { chat: given, ...more } = {}) => {
    const chat = given || await newChat(server);
    const body = question(chat, text, { consens_cloud: "named", ...more });
    return { chat, body, answer: server.request("POST", "/agent", body) };
  };
  const begun = (count = 1) => until(() => told("helper_start").length >= count && told("helper_start")[count - 1]);
  const end = (id, said) => server.tell({ t: "helper_end", id, text: "The flight is booked.", cut: false, sources: [], files: [], ...said });
  const decide = ({ chat, body }, hold, action, more = {}) => server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/hold`, { id: hold.id, action, ...more });
  return { ...made, sky, told, ask, begun, end, decide };
}

test("an order goes to consens, is followed, and its files land in the chat before consens forgets them", async (t) => {
  const { server, app, drivers, sky, told, ask, begun, end } = await setup(t);
  assert.equal(server.hellos[0].consens_cloud, true);
  const { chat, body, answer } = await ask(order(), { timezone: "Europe/Berlin" });
  const said = await begun();
  assert.deepEqual(said, { t: "helper_start", id: said.id, run: body.client_request_id, model: "cloud-computer", task: ORDER.task, timezone: "Europe/Berlin" });
  const [helper] = live(answer).helpers;
  assert.deepEqual([helper.id, helper.title, helper.provider, helper.label, helper.family, helper.state], [said.id, ORDER.title, "consens", "Cloud computer", "cloud", "running"]);
  server.tell({ t: "helper_step", id: said.id, on: "Muse Ember 1.1" });
  await until(() => live(answer).helpers[0].on === "Muse Ember 1.1");

  server.tell({ t: "helper_step", id: said.id, steps: [{ id: "a", name: "browser", status: "running", action: "open", url: "https://example.org", output: "secret" }, { id: "b", name: "Bad name" }] });
  await until(() => live(answer).helpers[0].step?.name === "browser");
  assert.equal(live(answer).helpers[0].step.action, "open");
  server.tell({ t: "helper_step", id: said.id, waiting: "browser" });
  await until(() => live(answer).helpers[0].waiting === true);
  server.tell({ t: "helper_step", id: said.id, waiting: null });
  await until(() => live(answer).helpers[0].waiting === undefined);

  sky.files.set(FILE, Buffer.from("a ticket"));
  sky.away = 2;
  end(said.id, { files: [{ id: FILE, name: "../ticket.png", mime: "image/png", size: 8, width: 4, height: 3 }, { id: "8".repeat(32), name: "gone.pdf", mime: "application/pdf", size: 1 }] });
  const { data } = last(await answer.finish());
  const files = await filesOf(server, chat);
  assert.deepEqual(files.map(({ name, mime, kind, width, height }) => [name, mime, kind, width, height]), [["ticket.png", "image/png", "vm_file", 4, 3]]);
  const placed = /ticket\.png \(at (ticket-[^)]+\.png)\)/.exec(data.response)?.[1];
  assert.match(data.response, /^1\. Book the flight \(Cloud computer\): done\n\nThe flight is booked\.\n\n\[Files it brought/);
  assert.match(data.response, /Files that did not arrive: gone\.pdf\./);
  assert.equal(fs.readFileSync(path.join(app.store.get(chat).folder, placed), "utf8"), "a ticket");
  assert.equal(data.turn.changes, undefined, "what was brought is no work of the answer");
  assert.deepEqual(told("helper_got").map(({ id }) => id), [said.id]);
  assert.deepEqual(told("helper_over").map(({ run }) => run), [body.client_request_id]);
  assert.match(drivers.claude.log[0].text, /\n\n\[Named with @: the person wants `use_cloud_computer` used for this answer\]$/);
  const { turns: [turn] } = await conversation(server, said.id);
  assert.equal(turn.consensus, "The flight is booked.", "what it brought is said to the model alone");
  assert.ok(!JSON.stringify(turn.agent_activity).includes("secret"));
  await until(() => app.runs.idle);
});

test("stopping the cloud helper withdraws its waiting question", async t => {
  const { server, told, ask, begun } = await setup(t, { greeting: { consens_helpers: true, consens_cloud: true, news: true } });
  const { chat, answer } = await ask(order());
  const { id } = await begun();
  server.tell({ t: "helper_step", id, waiting: "browser", question: "a".repeat(20) });
  const { question } = await until(() => told("news")[0]);
  assert.match(question, /^[a-f0-9]{32}$/);
  const { request } = live(answer).helpers[0];
  await server.ask("POST", `/agent/chats/${id}/requests/${request}/stop`, {});
  await answer.finish();
  assert.deepEqual(told("news")[1], { t: "news", kind: "over", chat, question });
});

test("without @Cloud the person is asked once for the chat, and the yes stands in it", async (t) => {
  const { server, told, ask, begun, end, decide } = await setup(t);
  const first = await ask(order(ORDER, { title: "Second", task: "And this." }), { consens_cloud: undefined });
  const hold = await until(() => holdOf(first.answer));
  assert.deepEqual([hold.kind, hold.proof, hold.auto, hold.access], ["access", false, undefined, { kind: "cloud", ...ORDER }]);
  assert.deepEqual(told("helper_start"), [], "nothing begins before the yes");
  assert.equal((await decide(first, hold, "always")).status, 422);
  assert.equal((await decide(first, hold, "continue")).status, 200);
  end((await begun()).id);
  // The second order of the same answer asks nobody.
  end((await begun(2)).id);
  await first.answer.finish();
  const shown = await conversation(server, first.chat);
  assert.equal(shown.turns[0].agent_activity.filter(({ kind }) => kind === "hold").length, 1);
  assert.equal((await server.ask("GET", "/bookmarks")).json.bookmarks[0].project.cloud, true);
  assert.deepEqual(told("helper_over").map(({ run }) => run), [first.body.client_request_id]);
  // The page sends the yes along from now on.
  const next = await ask(order(), { chat: first.chat, consens_cloud: true });
  end((await begun(3)).id);
  await next.answer.finish();
  assert.equal(holdOf(next.answer), undefined);
  assert.doesNotMatch((await conversation(server, first.chat)).turns[1].consensus, /REFUSED/);
});

test("one no counts for the answer, and what the person wrote with it reaches the model", async (t) => {
  const { told, ask, decide } = await setup(t);
  const first = await ask(order(ORDER, ORDER), { consens_cloud: undefined });
  const hold = await until(() => holdOf(first.answer));
  await decide(first, hold, "steer", { text: "Use the train." });
  const { data } = last(await first.answer.finish());
  assert.match(data.response, /REFUSED The person does not want the cloud computer used for this answer\. They wrote: Use the train\. Nothing was started\./);
  assert.equal(frames(first.answer.text()).filter(({ type, data: one }) => type === "hold" && one.hold).length, 1);
  assert.deepEqual(told("helper_start"), []);
});

test("Full auto does not answer the card: that yes has to reach consens", async (t) => {
  const { app, told, ask, decide, begun, end } = await setup(t);
  const one = await ask(order(), { consens_cloud: undefined });
  const hold = await until(() => holdOf(one.answer));
  app.runs.running.get(one.chat).holds.free = () => true;
  app.runs.running.get(one.chat).holds.settle();
  assert.equal(app.runs.running.get(one.chat).holds.hold.id, hold.id);
  assert.deepEqual(told("helper_start"), []);
  assert.deepEqual(app.local().holds, [], "nor can it be said at the computer itself");
  await decide(one, hold, "continue");
  end((await begun()).id);
  await one.answer.finish();
});

test("why it cannot be used is said in words, with nothing left at work", async (t) => {
  for (const [code, words] of [["cloud_busy", /failed: The person's cloud computer is busy/], ["allowance_reached", /failed: The person's daily allowance at consens is used up/],
    ["cloud_unavailable", /failed: The person's cloud computer is not available/], ["cloud_time_over", /failed: The time the person's cloud computer/],
    ["hold_timeout", /failed: It asked the person for something/], ["interrupted", /failed: The work at consens was cut off/]]) {
    const { app, ask, begun, end, told } = await setup(t);
    const { answer } = await ask(order());
    const { id } = await begun();
    end(id, { text: undefined, code });
    assert.match(last(await answer.finish()).data.response, words);
    assert.equal(live(answer).helpers[0].code, code);
    assert.deepEqual(told("helper_got").map((one) => one.id), [id]);
    assert.notEqual(reasonOf("consens", code), reasonOf("consens", "provider_error"));
    await until(() => app.runs.idle);
  }
});

test("a cut line and a Stop: the order goes on, or ends at consens too", async (t) => {
  const { server, app, told, ask, begun } = await setup(t);
  const one = await ask(order());
  const { id } = await begun();
  server.cut();
  const again = await begun(2);
  assert.deepEqual([again.id, again.again], [id, true]);
  await server.ask("POST", `/agent/chats/${one.chat}/requests/${one.body.client_request_id}/stop`, {});
  await until(() => told("helper_stop").length);
  assert.equal(told("helper_stop")[0].id, id);
  await until(() => app.runs.idle);
});

test("a Stop while its files are fetched keeps consens from holding them", async (t) => {
  const { app, sky, told, ask, begun, end, server } = await setup(t);
  const one = await ask(order());
  const { id } = await begun();
  sky.away = 1e6;
  end(id, { files: [{ id: FILE, name: "a.txt", mime: "text/plain", size: 1 }] });
  await until(() => sky.away < 1e6);
  await server.ask("POST", `/agent/chats/${one.chat}/requests/${one.body.client_request_id}/stop`, {});
  await until(() => app.runs.idle && told("helper_got").length);
  assert.deepEqual(await filesOf(server, one.chat), []);
});

test("in a project its files lie beside the chat, never in the project, and its steps are no work done there", async (t) => {
  const userHome = tempDir(t);
  const { server, app, sky, ask, begun, end } = await setup(t, { userHome });
  const project = path.join(userHome, "Project");
  fs.mkdirSync(project);
  app.access.grant("folder");
  assert.equal(await app.access.addFolder(project), "");
  const browser = await (await Browser.make()).approved(app);
  const line = browser.at(server, { id: app.access.shown("", {}).folders[0].id, access: "folder" });
  const chat = await newChat(server);
  const answer = line.request("POST", "/agent", question(chat, order(), { consens_cloud: "named" }));
  const { id } = await begun();
  server.tell({ t: "helper_step", id, steps: [{ id: "a", name: "vm_edit_file", status: "succeeded", path: "app.js" }] });
  sky.files.set(FILE, Buffer.from("a table"));
  end(id, { files: [{ id: FILE, name: "table.csv", mime: "text/csv", size: 7 }] });
  const { data } = last(await answer.finish());
  const [, at] = /table\.csv \(at ([^)]+)\)/.exec(data.response);
  assert.ok(path.isAbsolute(at) && !at.startsWith(project));
  assert.equal(fs.readFileSync(at, "utf8"), "a table");
  assert.deepEqual(fs.readdirSync(project), []);
  assert.deepEqual([...app.runs.edited(app.store.findTurn(chat, data.turn.id) && { turn: data.turn })], []);
});

test("it is offered only where the account has one, and never to a helper or an answer that began by itself", async (t) => {
  const without = await setup(t, { greeting: { consens_helpers: true } });
  const { answer } = await without.ask(order());
  assert.match(last(await answer.finish()).data.response, /NO TOOL/);

  const { app, ask, told } = await setup(t);
  const helped = await ask(`delegate ${JSON.stringify([{ title: "A", task: order() }])}`);
  assert.doesNotMatch(last(await helped.answer.finish()).data.response, /Cloud computer/);
  assert.deepEqual(told("helper_start"), []);
  const refusing = await app.cloud.call(null, "", ORDER, new AbortController().signal);
  assert.equal(refusing.failed, true);
  const entry = {};
  app.runs.running.set("x", { entry, unprompted: true, begun: true, helpers: [] });
  assert.match((await app.cloud.call(entry, "", ORDER, new AbortController().signal)).parts[0], /began by itself/);
  app.runs.running.delete("x");
});

test("one longer than consens takes is refused here, where the AI can still shorten it", async (t) => {
  const { app, ask, told } = await setup(t);
  const { answer } = await ask(order({ title: "Long", task: "x".repeat(8001) }));
  assert.match(last(await answer.finish()).data.response, /REFUSED `task` is longer than 8000 characters\. Nothing was started\./);
  assert.deepEqual(told("helper_start"), []);
  assert.match(app.cloud.tools()[0].inputSchema.properties.task.description, /8000 characters/);
});

test("it counts among the helpers of an answer, and an empty order is none", async (t) => {
  const { app, ask, begun, end } = await setup(t);
  const { answer } = await ask(order(...Array.from({ length: 5 }, (_, i) => ({ title: `Part ${i + 1}`, task: "x" })), { title: "", task: "x" }, { title: "x", task: " " }));
  for (let i = 1; i <= 4; i += 1) end((await begun(i)).id);
  const { response } = last(await answer.finish()).data;
  assert.match(response, /REFUSED One answer can have 4 helpers, and 4 have been used\. Nothing was started\./);
  await until(() => app.runs.idle);
});

test("small cloud files travel three at a time and land in order, large or unknown ones alone", async () => {
  const cloud = new Cloud({}, {});
  const requested = [], written = [], release = [];
  cloud.fetch = (address) => new Promise((resolve) => {
    requested.push(address.at(-1));
    release.push(() => resolve(Buffer.from(address.at(-1))));
  });
  cloud.keep = (_, file, bytes) => { written.push(bytes.toString()); return file; };
  const helper = { chat: "a".repeat(32), parent: { run: {} }, halted: new Promise(() => {}) };
  const files = [10, 10, 20, 10, 5 * 1024 * 1024, undefined, 7].map((size, i) => ({ name: "same.txt", id: String(i).repeat(32), size }));
  const taken = cloud.take(helper, files);
  assert.deepEqual(requested, ["0", "1", "2"]);
  release[1]();
  release[2]();
  await Promise.resolve();
  assert.deepEqual(written, []);
  release[0]();
  for (let i = 3; i < files.length; i += 1) {
    await until(() => release[i]);
    assert.equal(requested.length, i + 1);
    release[i]();
  }
  await taken;
  assert.deepEqual(written, ["0", "1", "2", "3", "4", "5", "6"]);
});
