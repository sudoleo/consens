/** Page and server can go back to a version that knows neither the accounts nor today's Full Auto. The program stays. */
import assert from "node:assert/strict";
import test from "node:test";

import { accounts, computer, granted, newChat, question, until } from "./helpers.mjs";
import { planner } from "./planner.mjs";
import { claudePermission } from "../../connect/asking.mjs";

process.env.TZ = "Europe/Berlin";
const OLD = { accounts: undefined };
const PUSH = { tool_name: "Bash", input: { command: "git push", dangerouslyDisableSandbox: true } };

/** What comes over the line is heard in its order. */
const greeted = (server, more) => { server.welcome(more); return server.ask("GET", "/access"); };

async function setup(t, { most = "folder", ...options } = {}) {
  const made = await granted(t, { most, letters: { settles: 0, again: 30 }, ...options });
  const { app, server, browser, folder, drivers } = made;
  if (most === "folder") app.access.grant("folder", true, 2);
  const place = { id: folder, access: most };
  const body = (chat, text, project, more) => question(chat, text, { project: { ...place, ...project }, ...more });
  const shown = async (chat) => (({ auto, follow_auto: follows }) => Boolean(auto || follows))((await server.ask("GET", "/bookmarks")).json.bookmarks.find(({ id }) => id === chat).project);
  return {
    ...made, place, shown,
    /** As today's page says it, with what it shows. */
    say: (chat, text, project = {}, more = {}) => browser.send(server, "POST /agent", body(chat, text, project, more)),
    /** As the page of before says it: no account, and Full Auto without the consent. */
    before: (chat, text, project = {}, more = {}) => browser.send(server, "POST /agent", body(chat, text, project, { sign_in: undefined, ...more })),
    back: () => greeted(server, OLD),
    forth: () => greeted(server),
    working: (chat) => until(() => { const run = app.runs.running.get(chat); return run?.begun && run; }),
    opened: (provider = "claude") => drivers[provider].log.at(-1),
    /** What comes of a command that needs the rights of the person. */
    async push(run, { commands, access, workspace } = drivers.claude.log.at(-1)) {
      let how = "";
      const { behavior } = await claudePermission(PUSH, {
        commands, access, folder: workspace, there: () => true, emit: ({ reason }) => { how = reason; },
        hold: async (request) => { if (request.inside || run.holds.known(request)) return run.holds.ask(request); how = "asks"; return { action: "deny" }; },
      });
      return behavior === "allow" ? "runs" : how;
    },
  };
}
/** The two ways a chat has it. */
const ON = { follow_auto: true, consent: 2 };
const both = [["the default", ON], ["its own switch", { auto: true, consent: 2 }]];

/** Somebody is signed in with both plans. */
async function signedIn({ app, drivers }) {
  for (const driver of Object.values(drivers)) driver.accounts = true;
  await app.providers.refresh();
}

test("a page that names no account is refused by a server that knows them, and answered where the server does not", async (t) => {
  const made = await setup(t), { app, server, browser, place, before, back, forth, shown } = made;
  await signedIn(made);
  const chat = await newChat(server), base = `/agent/chats/${chat}`, turn = "e".repeat(32);
  const ways = async () => {
    const codes = [(await before(chat, "hi", { auto: true })).json?.code];
    for (const [method, path, more] of [["POST", "/chats/warm", { project: place }], ["POST", `${base}/requests/req-1/notes`], ["POST", `${base}/turns/${turn}/review`], ["POST", `${base}/turns/${turn}/pick`],
      ["POST", `${base}/resume`], ["POST", `${base}/git/review`], ["POST", `${base}/later`], ["POST", `${base}/shorten`], ["POST", "/planned"], ["PATCH", `/planned/${turn}`, { text: "new" }]]) {
      codes.push((await browser.send(server, `${method} ${path}`, { ...more, sign_in: undefined })).json?.code);
    }
    return codes.filter((code) => /_account_/.test(code));
  };
  const refused = await ways();
  assert.ok(refused.length > 8, refused.join());
  await back();
  assert.deepEqual(await ways(), []);
  // That page switches Full Auto on by itself for a new chat in a folder.
  assert.equal(app.store.get(chat).turn_count, 1);
  assert.deepEqual([app.runs.auto(chat), await shown(chat)], [false, false]);
  await forth();
  assert.deepEqual(await ways(), refused);
  assert.equal(app.runs.auto(chat), false);
});

test("an account that is named has to be the one that is here, whatever the server", async (t) => {
  const made = await setup(t), { app, server, say, back } = made;
  await signedIn(made);
  await back();
  const chat = await newChat(server);
  assert.equal((await say(chat, "hi", {}, { sign_in: accounts(app) })).status, 200);
  const other = await say(chat, "hi", {}, { sign_in: `${"a".repeat(24)}.${"b".repeat(24)}` });
  assert.deepEqual([other.status, other.json.code], [409, "claude_account_changed"]);
});

for (const [how, project] of both) test(`Full Auto by ${how} rests with a server of before, and holds again with one of today`, async (t) => {
  const { app, server, say, before, back, forth, shown, working, push } = await setup(t);
  const chat = await newChat(server);
  await say(chat, "hi", project);
  assert.equal(await shown(chat), true);
  await back();
  assert.equal(await shown(chat), false);
  const answer = before(chat, "think hush");
  const run = await working(chat);
  assert.equal(await push(run), "asks");
  // The next server is there while this answer works.
  await forth();
  assert.equal(await shown(chat), true);
  assert.equal(await push(run), "runs");
  app.runs.stop(chat, run.request);
  await answer;
  await back();
  await before(chat, "once more");
  await forth();
  assert.equal(app.runs.auto(chat), true);
});

test("nobody can switch it on meanwhile, neither for a chat that is there nor for a new one", async (t) => {
  const { app, server, browser, say, back, shown } = await setup(t);
  const chat = await newChat(server), other = await newChat(server);
  await say(chat, "hi");
  await back();
  assert.equal((await browser.send(server, `PATCH /chats/${chat}/auto`, { on: true, consent: 2 })).status, 409);
  // A tab of today that is still open.
  for (const project of [ON, { auto: true, consent: 2 }]) assert.equal((await say(other, "hi", project)).status, 200);
  assert.deepEqual([app.runs.auto(chat), app.runs.auto(other), await shown(chat), await shown(other)], [false, false, false, false]);
});

test("what asks for a command does not offer to switch it on meanwhile", async (t) => {
  const { app, server, say, before, back, forth, working } = await setup(t);
  const offered = async (begin, chat) => {
    const answer = begin(chat, "think hush"), run = await working(chat);
    run.holds.ask({ command: "git push" });
    const { auto = false } = run.holds.hold;
    app.runs.stop(chat, run.request);
    await answer;
    return auto;
  };
  const chat = await newChat(server);
  assert.equal(await offered(say, chat), true);
  await back();
  assert.equal(await offered(before, chat), false);
  await forth();
  assert.equal(await offered(say, chat), true);
});

test("the switch in the middle of an answer: a folder asks with the next step, the whole computer ends", async (t) => {
  for (const most of ["folder", "all"]) {
    const { app, server, say, back, forth, working, push, opened } = await setup(t, { most });
    const chat = await newChat(server);
    const answer = say(chat, "think hush", ON);
    const run = await working(chat);
    assert.equal(opened().access, most);
    if (most === "folder") assert.equal(await push(run), "runs");
    await back();
    if (most === "folder") {
      assert.equal(run.stopping, "");
      assert.equal(await push(run), "asks");
      app.runs.stop(chat, run.request);
    }
    await answer;
    assert.equal(app.store.turn(chat, 1).error_code, "cancelled");
    await forth();
    assert.equal(app.runs.auto(chat), true);
  }
});

test("a task in a copy has no command of its own meanwhile, and says why", async (t) => {
  const { app, server, say, back, forth, working, push, opened, shown } = await setup(t);
  const main = await newChat(server);
  await say(main, "coordinate", ON, { coordinates: true });
  await say(main, `use ${JSON.stringify([["start_chat", { title: "Lamp", task: "think hush", model: "plan:claude:opus" }]])}`, ON);
  const { id } = await until(() => [...app.store.chats.values()].find(({ title }) => title === "Lamp"));
  const run = await working(id), entry = opened();
  assert.equal(await push(run, entry), "runs");
  await back();
  assert.deepEqual([await shown(main), await shown(id), await push(run, entry)], [false, false, "rest"]);
  await forth();
  assert.deepEqual([await shown(main), await shown(id), await push(run, entry)], [true, true, "runs"]);
  // Taken from the project chat while it rests, it is taken from its task too.
  await back();
  app.runs.setAuto(main, false);
  await forth();
  assert.deepEqual([await shown(main), await shown(id)], [false, false]);
  app.runs.stop(id, run.request);
  await until(() => app.runs.idle);
});

test("a scheduled task runs without it meanwhile", async (t) => {
  for (const old of [true, false]) {
    const { app, server, plan, go, settled, folder } = await planner(t, { most: "folder" });
    app.access.grant("folder", true, 2);
    assert.equal((await plan({ project: { id: folder, access: "folder" } })).status, 201);
    if (old) await greeted(server, OLD);
    const free = [], { start } = app.runs;
    app.runs.start = function begin(...all) { const live = start.apply(this, all); free.push(this.freeIn(this.running.get(all[0]))); return live; };
    go("2026-03-02T08:00:00+01:00");
    await settled("done");
    assert.deepEqual(free, [!old]);
  }
});

for (const [how, end] of [
  ["in the chat", ({ server, chat }) => server.ask("PATCH", `/chats/${chat}/auto`, { on: false })],
  ["at the computer, also when it is switched on there once more", ({ app }) => { app.access.turnOff(); app.access.grant("folder", true, 2); }],
  ["with the browser that had switched it on", ({ app, browser }) => app.access.removeDevice(browser.id)],
  ["with the right to the folder", ({ server, chat }) => server.ask("PATCH", `/chats/${chat}/access`, { access: "own" })],
]) test(`what is taken away ${how} meanwhile does not come back`, async (t) => {
  const made = await setup(t), { app, server, say, back, forth } = made;
  const chat = await newChat(server);
  await say(chat, "hi", ON);
  await back();
  await end({ ...made, chat });
  await until(() => !app.store.get(chat).allowed?.rests);
  await forth();
  assert.equal(app.runs.auto(chat), false);
});

test("it rests over a restart too, until a server of today is there", async (t) => {
  const { app, server, home, say, back } = await setup(t);
  const chat = await newChat(server);
  await say(chat, "hi", ON);
  await back();
  await app.stop();
  server.greeting = OLD;
  const next = await computer(t, { server, home });
  assert.equal(next.app.runs.auto(chat), false);
  server.greeting = {};
  server.cut();
  await until(() => next.app.runs.auto(chat));
});

test("a line that is lost changes nothing until a server answers again", async (t) => {
  const { app, server, say } = await setup(t);
  const chat = await newChat(server);
  await say(chat, "hi", ON);
  server.greet = false;
  server.cut();
  await until(() => !app.link.up);
  assert.equal(app.runs.auto(chat), true);
  Object.assign(server, { greet: true, greeting: OLD });
  server.cut();
  await until(() => app.link.up);
  assert.equal(app.runs.auto(chat), false);
});
