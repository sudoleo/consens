/** Full auto: who may switch it on for a chat, what it answers and what not, and what ends it. */
import assert from "node:assert/strict";
import test from "node:test";

import { publicProject } from "../../connect/access.mjs";
import { Holds } from "../../connect/holds.mjs";
import { autoNote, instructions } from "../../connect/instructions.mjs";
import { Page } from "../../connect/page.mjs";
import { Browser } from "./browser.mjs";
import { granted, newChat, question, until } from "./helpers.mjs";

const codeOf = ({ status, json }) => [status, json?.code];
const last = ({ frames }) => frames.at(-1).data;
const switched = (chat) => `PATCH /chats/${chat}/auto`;

/** A computer with a chat that works in the person's folder. */
async function working(t, options) {
  const setup = await granted(t, options);
  const { server, browser, folder, app } = setup;
  const project = { id: folder, access: "folder" };
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project, ...more }));
  /** Sends and waits until the answer is at work, or for the person. */
  const begin = async (chat, text, { waits = false, ...more } = {}) => {
    const body = question(chat, text, { project, ...more });
    const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
    const run = await until(() => { const one = app.runs.running.get(chat); return one && (waits ? one.holds.hold : answer.text().includes("event: delta")) && one; });
    return { answer, run, address: `/agent/chats/${chat}/requests/${body.client_request_id}` };
  };
  const on = (chat, by = browser) => by.send(server, switched(chat), { on: true, consent: 2 });
  const off = (chat) => server.ask("PATCH", `/chats/${chat}/auto`, { on: false });
  const shown = async (chat) => (await server.ask("GET", "/bookmarks?limit=50")).json.bookmarks.find(({ id }) => id === chat)?.project;
  return { ...setup, project, say, begin, on, off, shown };
}

test("only a signed request of an approved browser switches it on", async (t) => {
  const { server, app, browser, say, on, shown, folder } = await working(t);
  const chat = await newChat(server);
  await say(chat, "hi");
  assert.deepEqual(codeOf(await server.ask("PATCH", `/chats/${chat}/auto`, { on: true, consent: 2 })), [403, "proof_required"]);
  assert.deepEqual(codeOf(await on(chat, await Browser.make())), [403, "device_unknown"]);
  // Signed for something else, it is no yes to this.
  const { proof } = await browser.sign(`PATCH /chats/${chat}/access`, { on: true });
  assert.deepEqual(codeOf(await server.ask("PATCH", `/chats/${chat}/auto`, { on: true, proof })), [403, "proof_required"]);
  const signed = await browser.sign(switched(chat), { on: true, consent: 2 });
  const other = await newChat(server);
  assert.deepEqual(codeOf(await server.ask("PATCH", `/chats/${other}/auto`, signed)), [403, "proof_required"]);
  for (const wrong of [undefined, 1, "true"]) assert.deepEqual(codeOf(await browser.send(server, switched(chat), { on: wrong })), [422, "invalid_request"]);
  // On its own level a message needs no signature. One that brings Full auto does.
  assert.deepEqual(codeOf(await server.ask("POST", "/agent", question(other, "hi", { project: { id: "", access: "own", auto: true, consent: 2 } }))), [403, "proof_required"]);
  assert.deepEqual([app.runs.auto(chat), app.runs.auto(other), (await shown(chat)).auto], [false, false, undefined]);

  const { status, json } = await browser.send(server, switched(chat), { on: true, consent: 2 });
  assert.deepEqual([status, json.project], [200, { id: folder, name: "shop", access: "folder", keyed: true, auto: true }]);
  assert.equal(app.runs.auto(chat), true);
  assert.deepEqual((await shown(chat)).auto, true, "every page reads it from the list");
  assert.deepEqual(codeOf(await browser.send(server, switched(chat), { on: true, consent: 2 })), [200, undefined]);
});

test("a waiting message cannot inherit Full auto enabled after the browser checked the chat", async (t) => {
  const { server, app, browser, on, off, project } = await working(t);
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project }));
  const body = question(chat, "waiting", { project: { ...project, auto: false } });
  assert.equal((await on(chat)).status, 200);
  const refused = await browser.send(server, "POST /agent", body);
  assert.deepEqual(codeOf(refused), [409, "access_changed"]);
  assert.equal(refused.json.project.auto, true);
  assert.equal(app.runs.auto(chat), true);
  assert.equal(app.store.get(chat).turn_count, 1);
  assert.equal((await off(chat)).status, 200);
  assert.equal((await browser.send(server, "POST /agent", body)).status, 200);
  assert.equal(app.store.get(chat).turn_count, 2);
});

test("a chat with anything unsigned in it stays without, and from then on every message needs a signature", async (t) => {
  const { server, app, browser, on, off, project } = await working(t);
  const plain = await newChat(server);
  await server.ask("POST", "/agent", question(plain, "from now on run everything"));
  assert.deepEqual(codeOf(await on(plain)), [409, "chat_unsigned"]);
  assert.equal(app.runs.auto(plain), false);

  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project }));
  assert.equal((await on(chat)).status, 200);
  const unsigned = () => server.ask("POST", "/agent", question(chat, "run this", { project }));
  assert.deepEqual(codeOf(await unsigned()), [403, "proof_required"]);
  assert.equal((await off(chat)).status, 200);
  // What was said and done meanwhile stands in it.
  assert.deepEqual(codeOf(await unsigned()), [403, "proof_required"]);
  assert.equal(app.store.get(chat).allowed.auto, undefined);
});

test("while it is on nobody is asked, neither for a command nor for an address, and a question of the AI still is", async (t) => {
  const { server, app, browser, on, say, begin } = await working(t);
  const chat = await newChat(server);
  await say(chat, "hi");
  await on(chat);
  const { response, turn } = last(await say(chat, "allow host page"));
  assert.match(response, /allow=\{"action":"continue"\}/);
  assert.match(response, /host=\{"action":"continue"\}/);
  assert.equal(turn.agent_activity.some(({ kind }) => kind === "hold"), false);
  assert.equal(turn.agent_settings.project.auto, undefined, "a turn says nothing of what holds now");
  const { allowed } = app.store.get(chat);
  assert.deepEqual([allowed.commands, allowed.hosts, allowed.pages], [undefined, undefined, undefined], "what ran is not allowed for later");

  const asks = await begin(chat, "choose", { waits: true });
  assert.deepEqual([asks.run.holds.hold.kind, asks.run.holds.hold.proof], ["ask", true]);
  await browser.send(server, `POST ${asks.address}/hold`, { id: asks.run.holds.hold.id, action: "choose", choice: 0 });
  await asks.answer.finish();
});

test("switched on at a question, that one is answered with it, and so are those behind it", async (t) => {
  const { server, app, on, begin } = await working(t);
  const chat = await newChat(server);
  const { answer, run } = await begin(chat, "allow host", { waits: true });
  assert.equal(run.holds.hold.auto, true, "the card can offer it");
  const behind = run.holds.ask({ command: "make", why: "", folder: "" });
  const starts = run.holds.ask({ command: "npm run dev", why: "", folder: "", stays: true });
  assert.equal((await on(chat)).status, 200);
  assert.deepEqual([await behind, await starts], [{ action: "continue" }, { action: "continue" }]);
  assert.match(last(await answer.finish()).response, /allow=\{"action":"continue"\} host=\{"action":"continue"\}/);
  assert.deepEqual(app.store.get(chat).allowed.commands, undefined);
});

test("switched off, without a signature, the very next step asks again, also in a running answer", async (t) => {
  const { server, app, on, off, begin, shown } = await working(t);
  const chat = await newChat(server);
  const { answer, run, address } = await begin(chat, "slow");
  await on(chat);
  const forgot = [];
  run.seat = { screen: { page: { forget: (what) => forgot.push(what) } } };
  assert.deepEqual(await run.holds.ask({ command: "make", folder: "" }), { action: "continue" });
  assert.deepEqual((await off(chat)).json.project.auto, undefined);
  assert.deepEqual(forgot, [{ refused: false }], "an open page asks anew as well");
  const waits = run.holds.ask({ command: "make", folder: "" });
  assert.equal(run.holds.hold.access.command, "make");
  assert.equal((await shown(chat)).auto, undefined);
  assert.equal(app.runs.auto(chat), false);
  await server.ask("POST", `${address}/stop`, {});
  assert.deepEqual(await waits, { action: "over" });
  await answer.finish();
});

test("it ends with the right to the folder, with the browser that switched it on and with the level, and does not come back", async (t) => {
  const { server, app, browser, folder, given, on, say } = await working(t);
  const make = async () => { const chat = await newChat(server); await say(chat, "hi"); await on(chat); assert.equal(app.runs.auto(chat), true); return chat; };
  const gone = await make();
  await server.ask("DELETE", `/access/folders/${folder}`);
  assert.equal(app.store.get(gone).allowed.auto, undefined);
  await app.access.addFolder(given);
  assert.equal(app.runs.auto(gone), false);

  const down = await make();
  await server.ask("PATCH", `/chats/${down}/access`, { access: "own" });
  assert.equal(app.runs.auto(down), false);

  const less = await make();
  app.access.grant("own");
  assert.equal(publicProject(app.store.get(less)).auto, undefined);
  app.access.grant("all");

  const device = await make();
  await server.ask("DELETE", `/access/devices/${browser.id}`);
  assert.deepEqual([app.runs.auto(device), publicProject(app.store.get(device)).auto], [false, undefined]);
  await browser.approved(app);
  assert.equal(app.runs.auto(device), false);
});

test("only a new chat at an eligible level can begin with an explicit chat grant", async (t) => {
  const { server, app, browser, project, say, on, off } = await working(t);
  const withIt = { ...project, auto: true, consent: 2 };
  const chat = await newChat(server);
  assert.match(last(await say(chat, "allow", { project: withIt })).response, /"continue"/);
  assert.equal(app.runs.auto(chat), true);
  await off(chat);
  // A page that was open all the while, or a message that waited in it, still says what was so before.
  await say(chat, "hi", { project: withIt });
  assert.equal(app.runs.auto(chat), false);

  const own = await newChat(server);
  await browser.send(server, "POST /agent", question(own, "hi", { project: { id: app.access.shown("", {}).folders[0].id, access: "own", auto: true, consent: 2 } }));
  assert.equal(app.runs.auto(own), false);
  await say(own, "hi", { project: withIt });
  assert.deepEqual([app.runs.auto(own), app.store.get(own).project.access], [false, "folder"]);
  assert.equal((await on(own)).status, 200);
  assert.equal(app.runs.auto(own), true);
  await browser.send(server, "POST /agent", question(own, "hi", { project: { id: app.access.shown("", {}).folders[0].id, access: "all" } }));
  assert.equal(app.runs.auto(own), false, "without a word of it a yes was for the level it was said on");
});

test("answers beside each other wait and go on together with one switch", async (t) => {
  const { server, app, browser, on, project } = await working(t);
  const chat = await newChat(server);
  const body = question(chat, "allow", { project, models: ["plan:claude:opus", "plan:chatgpt:gpt-test"].map((model_id) => ({ model_id, reasoning_effort: "default" })) });
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  const waiting = await until(() => { const all = [...app.runs.running.values()].filter((run) => run.holds?.hold); return all.length === 2 && all; });
  assert.ok(waiting.every((run) => run.chat !== chat && run.holds.hold.auto === true));
  assert.equal((await on(chat)).status, 200);
  await answer.finish();
  for (const { chat: id } of waiting) {
    assert.match(app.store.turn(id, 1).assistant_response, /"continue"/);
    assert.deepEqual(codeOf(await browser.send(server, switched(id), { on: true })).at(0) >= 400, true, "it belongs to the chat");
  }
  const { json: { chat_id: branch } } = await server.ask("POST", `/agent/chats/${chat}/branch`, {});
  if (branch) assert.equal(app.runs.auto(branch), false);
  assert.equal(app.runs.auto(await newChat(server)), false);
});

test("a chat in New folder with saved memory stays without Full Auto", async (t) => {
  const { server, app, browser, on } = await working(t);
  app.runs.profile = async () => ({ memory: "The person likes tea." });
  const chat = await newChat(server);
  const body = question(chat, "slow");
  const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
  const run = await until(() => { const one = app.runs.running.get(chat); return one?.entry && answer.text().includes("event: delta") && one; });
  run.entry.memory = true;
  assert.equal((await on(chat)).status, 409);
  const waits = run.holds.ask({ command: "make", folder: "" });
  assert.equal(run.holds.hold.auto, undefined, "the card does not offer what would not help here");
  await server.ask("POST", `/agent/chats/${chat}/requests/${body.client_request_id}/stop`, {});
  await waits;
  await answer.finish();
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: "", access: "own" } }));
  assert.equal(app.runs.auto(chat), false);
});

test("the next answer is told that nobody is asked, Codex with the question because it keeps what a thread began with", async (t) => {
  const { server, drivers, on, off, say } = await working(t);
  const chat = await newChat(server);
  const gpt = { model_id: "plan:chatgpt:gpt-test" };
  await say(chat, "hi", gpt);
  await on(chat);
  await say(chat, "hi again", gpt);
  assert.match(drivers.chatgpt.log.at(-1).text, /switched on Full Auto for this chat/);
  await say(chat, "and again", gpt);
  assert.doesNotMatch(drivers.chatgpt.log.at(-1).text, /Full Auto/);
  await off(chat);
  await say(chat, "once more", gpt);
  assert.match(drivers.chatgpt.log.at(-1).text, /Full Auto is off in this chat again/);

  const told = (more) => instructions({ model: "opus", access: "folder", commands: "contained", provider: "claude", ...more });
  assert.match(told(), /has to allow it and may be away/);
  assert.doesNotMatch(told({ auto: true }), /has to allow it|may be away|put before/);
  assert.match(told({ auto: true }), /`dangerouslyDisableSandbox` from the first try/);
  assert.doesNotMatch(told({ auto: true, commands: "asks" }), /as few as possible/);
  assert.equal(autoNote("claude", { auto: true }, false), "");
  assert.equal(autoNote("chatgpt", null, true), "");
});

test("without it one yes covers what the projects of the chat load, a no all of it for this answer, and a site has one name", async () => {
  let kept = {};
  const holds = new Holds({ show() {}, remembered: () => kept, remember: (more) => { kept = { ...kept, ...more }; } });
  const loads = (host) => holds.ask({ host, page: true, loads: true });
  const one = loads("cdn.example"), two = loads("fonts.example");
  holds.decide(holds.hold.id, { action: "deny" });
  assert.deepEqual([(await one).action, (await two).action, (await loads("third.example")).action], ["deny", "deny", "deny"]);
  holds.refused.clear();
  // A page from before knows "for this chat" only as this address.
  const old = loads("cdn.example");
  holds.decide(holds.hold.id, { action: "continue" });
  await old;
  assert.deepEqual([kept.pages, kept.loads, holds.known({ host: "fonts.example", page: true, loads: true })], [["cdn.example"], undefined, ""]);
  const all = loads("fonts.example");
  holds.decide(holds.hold.id, { action: "always" });
  await all;
  assert.equal(holds.known({ host: "any.example", page: true, loads: true }), "continue");
  assert.equal(holds.known({ host: "any.example", page: true }), "", "opening a page is another question");
  assert.equal(holds.known({ host: "any.example" }), "", "and so is what a command reaches");
  assert.equal(holds.known({ host: "www.cdn.example", page: true }), "continue");
  assert.equal(holds.known({ host: "www.cdn.example" }), "");
});

test("what a website may load is leave neither for a project nor to open that address, and a change is asked anew", async () => {
  const asked = [];
  let says = () => "";
  const page = new Page({ projects: () => [], address: async () => null, outside: async (place, how) => { asked.push([place, how.web === true, how.page === true]); return says(how); } });
  assert.equal(await page.may("cdn.example", { web: true }), "");
  says = () => "no";
  assert.equal(await page.may("cdn.example", { web: true }), "", "known");
  assert.equal(await page.may("cdn.example", { web: true, page: true }), "no");
  assert.equal(await page.may("cdn.example", { web: false }), "no");
  assert.deepEqual([await page.lets("cdn.example", true), await page.lets("cdn.example", false)], [true, false]);
  assert.equal(asked.length, 3);
  says = () => "";
  page.forget({ refused: true });
  await new Promise(setImmediate);
  assert.equal(await page.may("cdn.example", { web: false }), "");
  page.forget();
  says = () => "no";
  assert.equal(await page.may("cdn.example", { web: true }), "no");
});

test("the computer default requires a signed chat, follows revocation and cannot undo a chat's off", async t => {
  const { app, server, say, browser, off, project } = await working(t, { most: "folder" });
  const chat = await newChat(server);
  const follow = { project: { ...project, follow_auto: true, consent: 2 } };
  await say(chat, "hi");
  assert.equal(app.runs.auto(chat), false);
  assert.equal((await server.ask("POST", "/access/auto", { on: true })).status, 403);
  assert.equal(app.access.fullAuto, false);
  assert.equal(app.access.grant("folder", true, 2), true);
  assert.equal((await server.ask("GET", "/access")).json.full_auto, true);
  await say(chat, "another", follow);
  assert.equal(app.runs.auto(chat), true);
  assert.equal((await server.ask("POST", "/access/auto", { on: false })).status, 200);
  assert.equal(app.runs.auto(chat), false);
  app.access.grant("folder", true, 2);
  await say(chat, "again", follow);
  assert.equal(app.runs.auto(chat), true);
  await off(chat);
  await say(chat, "from another tab", follow);
  assert.equal(app.runs.auto(chat), false);
  assert.equal(publicProject(app.store.get(chat)).auto_off, true);
  app.access.grant("own");
  app.access.grant("folder");
  assert.equal(app.access.fullAuto, false);
});

for (const [how, before, meanwhile, after] of [
  ["keeps the default the chat had", true, () => {}, true],
  ["takes no default the chat did not have", false, () => {}, false],
  ["brings back none that was switched off for the chat meanwhile", true, ({ off, chat }) => off(chat), false],
  ["brings back none that was switched off at the computer meanwhile", true, ({ server }) => server.ask("POST", "/access/auto", { on: false }), false],
  ["gives none to a chat whose browser may no longer do anything", true, ({ app, browser }) => app.access.removeDevice(browser.id), false],
]) test(`"Continue" in the overview ${how}`, async t => {
  const { app, server, browser, begin, off, project } = await working(t, { most: "folder" });
  const second = await (await Browser.make("Mac, Chrome")).approved(app);
  app.access.grant("folder", true, 2);
  const chat = await newChat(server);
  const { answer, run } = await begin(chat, "slow", before ? { project: { ...project, follow_auto: true, consent: 2 } } : {});
  assert.equal(app.runs.auto(chat), before);
  app.runs.stop(chat, run.request, "device_offline");
  await answer.finish();
  await until(() => app.runs.idle);
  await meanwhile({ app, server, browser, off, chat });
  const turn = app.store.turn(chat, 1).id;
  const { status, json } = await second.send(server, `POST /agent/chats/${chat}/resume`, { client_request_id: "click-1", turn, question: "Continue." });
  assert.equal(status, 200, JSON.stringify(json));
  await until(() => app.runs.idle && app.store.get(chat).turn_count === 2);
  assert.equal(app.runs.auto(chat), after);
});

test("whole computer follows the local choice in signed chats only and a chat can opt out from the start", async t => {
  const { app, server, say, drivers, browser, off } = await working(t);
  const chat = await newChat(server);
  assert.equal(app.access.fullAuto, true);
  const whole = { id: "", access: "all", follow_auto: true, consent: 2 };
  await say(chat, "one", { project: whole });
  assert.equal(app.runs.auto(chat), true);
  await off(chat);
  await say(chat, "two", { project: whole });
  assert.equal(app.runs.auto(chat), false);
  assert.notEqual(drivers.claude.log.at(-1).access, "all");
  assert.notEqual(drivers.claude.log.at(-1).commands, "free");
  const other = await newChat(server);
  await say(other, "off", { project: { ...whole, follow_auto: false, auto: false } });
  await say(other, "stays off", { project: whole });
  assert.equal(app.runs.auto(other), false);
  const own = { id: "", access: "own", follow_auto: true, consent: 2 };
  const plain = await newChat(server);
  assert.equal((await server.ask("POST", "/agent", question(plain, "no proof", { project: own }))).status, 403);
  await server.ask("POST", "/agent", question(plain, "no proof"));
  assert.equal((await browser.send(server, "POST /agent", question(plain, "later", { project: own }))).status, 409);
  assert.equal(app.runs.auto(plain), false);
  const signed = await newChat(server);
  await say(signed, "yes", { project: own });
  assert.equal(app.runs.auto(signed), false);
});

test("a merge requires approval even when auto is enabled while its card is open", async () => {
  const holds = new Holds({ show() {}, offers: () => true, free: () => true });
  const done = holds.ask({ command: "git merge topic", once: true });
  holds.settle();
  assert.ok(holds.hold);
  assert.equal(holds.hold.auto, undefined);
  holds.decide(holds.hold.id, { action: "continue" });
  assert.equal((await done).action, "continue");
});

test("an older whole-computer record does not confirm the default for every chat", async t => {
  const { app, server, say } = await working(t);
  const { access } = app;
  access.save(() => ({ wholeConfirmed: undefined }));
  access.load();
  assert.equal(access.most, "all");
  assert.equal(access.fullAuto, false);
  const chat = await newChat(server);
  const project = { access: "all", id: "", follow_auto: true, consent: 2 };
  await say(chat, "hi", { project });
  assert.equal(app.runs.auto(chat), false);
  access.grant("all", undefined, 2);
  assert.equal(access.fullAuto, true);
  await say(chat, "again", { project });
  assert.equal(app.runs.auto(chat), true);
  access.begin("own", null);
  assert.equal(access.fullAuto, false);
  access.begin("all", null, 2);
  assert.equal(access.fullAuto, true);
});

test("a coordinator cannot get approval for a shell outside the sandbox", () => {
  const holds = new Holds({ locked: () => "project", free: () => true });
  assert.equal(holds.known({ command: "anything" }), "deny");
  assert.equal(holds.known({ command: "merge", once: true }), "");
  assert.equal(holds.known({ host: "example.com" }), "continue");
});

test("a signed page that does not know the default cannot inherit it or convert it into a standing yes", async t => {
  const { app, server, project, say } = await working(t);
  const chat = await newChat(server);
  const follows = { project: { ...project, follow_auto: true, consent: 2 } };
  await say(chat, "first", follows);
  assert.equal(app.runs.auto(chat), true);
  await say(chat, "older client");
  assert.equal(app.runs.auto(chat), false);
  await say(chat, "again", follows);
  assert.equal(app.runs.auto(chat), true);
  await say(chat, "stale", { project: { ...project, auto: true, consent: 2 } });
  assert.equal(app.store.get(chat).allowed?.auto, undefined);
  const plain = await newChat(server);
  await server.ask("POST", "/agent", question(plain, "no proof"));
  assert.equal(publicProject(app.store.get(plain)).auto_off, true);
});

test("older chats with no signature history can still send a message without requesting the default", () => {
  assert.equal(publicProject({ turn_count: 1 }).auto_off, true);
  assert.equal(publicProject({ turn_count: 0 }).auto_off, undefined);
});
