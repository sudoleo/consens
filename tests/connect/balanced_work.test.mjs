/** A task meets a limit in the middle of its work and another plan finishes it (connect/balancer.mjs), while its changes are compared and brought into the project (combine.mjs, projects.mjs). Each of these happens once. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { granted, newChat, question, until } from "./helpers.mjs";

const HOUR = 3600_000, GPT = "plan:chatgpt:gpt-test";
const BASE = "red blue green\n", MINE = "black blue green\n", THEIRS = "red blue white\n", BOTH = "black blue white\n";
const work = (files, steps = 3) => `use ${JSON.stringify([["work", { steps, files }]])}`;
const planOf = (turn) => turn.agent_settings.selection.model_id.split(":")[1];

/** Once `left` is set, the plan does what it is told and only then says that it is used up. Set up before a session is open, for one that is kept warm is not opened again. */
function breaksOff(driver) {
  const open = driver.open.bind(driver), state = { left: 0 };
  driver.open = async (options) => {
    const session = await open(options), ask = session.ask.bind(session);
    session.ask = async (...given) => {
      const result = await ask(...given);
      if (options.search === false || state.left <= 0) return result;
      state.left -= 1;
      return { k: "failed", code: "limit_reached", session: session.id, resets_at: (Date.now() + HOUR) / 1000 };
    };
    return session;
  };
  return state;
}

async function setup(t) {
  const made = await granted(t, { letters: { settles: 0, again: 30 }, later: { after: 0, waits: 60_000, again: 20, settles: 0, hop: 0 }, balancing: { room: async () => true } });
  const { app, server, browser, folder, project, drivers } = made;
  app.checks.room = async () => true;
  assert.equal((await browser.send(server, "POST /balance", { on: true, lang: "en" })).status, 200);
  fs.writeFileSync(path.join(project, "a.txt"), BASE);
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project: { id: folder, access: "all" }, ...more }));
  const compared = [], transfers = [], limits = { claude: breaksOff(drivers.claude), chatgpt: breaksOff(drivers.chatgpt) };
  for (const [plan, driver] of Object.entries(drivers)) driver.titles = async (text) => { compared.push({ plan, files: JSON.parse(text).map(({ name }) => name) }); return "[0]"; };
  const { projects } = app.runs, bring = projects.bring.bind(projects);
  projects.bring = async (id, how) => { const steps = await bring(id, how); transfers.push({ id, files: steps.filter(({ done }) => done).map((step) => step.path) }); return steps; };
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size && !app.coordination.timers.size && !app.later.chats.length, 20_000);
  const turns = async (chat) => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
  const shape = async (chat) => (await turns(chat)).map((one) => [planOf(one), one.status]);
  /** The questions a plan got that contain `part`, without the reports, which quote. */
  const got = (plan, part) => drivers[plan].log.filter(({ text }) => text?.includes(part) && !text.startsWith("[Written by the app")).length;
  const read = (name, root = project) => { try { return fs.readFileSync(path.join(root, name), "utf8"); } catch { return null; } };
  /** Someone is at work in the project folder until the function it resolves to is called. */
  const busy = async () => {
    const writer = await newChat(server), writing = say(writer, "steps hush");
    await until(() => app.runs.running.get(writer)?.begun);
    return async () => { app.runs.stop(writer, app.runs.running.get(writer).request); await writing; };
  };
  return { ...made, say, compared, transfers, limits, quiet, turns, shape, got, read, busy };
}

test("a task that another plan finishes is done, compared, brought over and reported once", async (t) => {
  const { app, server, browser, folder, project, say, compared, transfers, limits, quiet, turns, shape, got, read } = await setup(t);
  app.access.setOriginal(folder, browser.id);
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true });
  limits.chatgpt.left = 1;
  // While the first plan is at work in its copy, the project gets another change on the same line.
  const { ask } = app.runs;
  app.runs.ask = function (run, ...more) { if (run.chat !== main && run.provider === "chatgpt") fs.writeFileSync(path.join(project, "a.txt"), THEIRS); return ask.call(this, run, ...more); };
  await say(main, `use ${JSON.stringify([["start_chat", { title: "Task", task: work({ "a.txt": MINE, "half.txt": "one" }), model: GPT }]])}`);
  await until(() => limits.chatgpt.left === 0);
  await quiet();
  const { id, twin, brought } = [...app.store.chats.values()].find((chat) => chat.started_by);
  assert.deepEqual(await shape(id), [["chatgpt", "failed"], ["claude", "completed"]]);
  assert.deepEqual([got("chatgpt", "half.txt"), got("claude", "Continue where the work stands")], [1, 1], "the task went out once, and once the word to go on");
  assert.deepEqual(compared, [{ plan: "claude", files: ["a.txt"] }], "only the finished answer is compared, by the plan that finished it");
  assert.deepEqual(transfers.map((one) => [one.id, one.files.sort()]), [[id, ["a.txt", "half.txt"]]]);
  assert.deepEqual([read("a.txt"), read("half.txt"), read("half.txt", twin.folder)], [BOTH, "one", "one"]);
  assert.deepEqual([brought.state, brought.clash, brought.turn], ["done", undefined, (await turns(id)).at(-1).id]);
  const reports = (await turns(main)).flatMap(({ agent_settings: { from_chats: from } }) => from || []);
  assert.deepEqual(reports.map((from) => [from.id, from.state]), [[id, "done"]]);
});

test("while finished work waits for the folder, the same chat meets a limit: nothing goes over until another plan is done, and then once", async (t) => {
  const { app, server, project, say, compared, transfers, limits, quiet, shape, got, read, busy } = await setup(t);
  const free = await busy(), chat = await newChat(server);
  const working = say(chat, work({ "a.txt": MINE }, 50), { auto_workspace: true });
  await until(() => app.store.get(chat)?.twin);
  fs.writeFileSync(path.join(project, "a.txt"), THEIRS);
  await working;
  await until(() => app.store.get(chat).brought?.state === "waits");
  assert.deepEqual(compared, [{ plan: "claude", files: ["a.txt"] }]);
  limits.claude.left = 1;
  // The one who had the folder is done just when the order to go on stands.
  const { begin } = app.later;
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  app.later.begin = async function (...given) { await gate; return begin.apply(this, given); };
  await say(chat, work({ "more.txt": "two" }));
  await until(() => app.later.of(chat));
  await free();
  await until(() => !app.runs.running.size);
  assert.deepEqual([transfers, read("a.txt"), read("more.txt")], [[], THEIRS, null], "half of the work goes nowhere");
  open();
  await quiet();
  assert.deepEqual(await shape(chat), [["claude", "completed"], ["claude", "failed"], ["chatgpt", "completed"]]);
  assert.deepEqual([got("claude", "more.txt"), got("chatgpt", "Continue where the work stands")], [1, 1]);
  assert.deepEqual(compared.map(({ plan }) => plan), ["claude", "chatgpt"], "one comparison for each finished answer, none for the broken one");
  assert.deepEqual(transfers.map(({ files }) => files.sort()), [["a.txt", "more.txt"]]);
  assert.deepEqual([read("a.txt"), read("more.txt")], [BOTH, "two"]);
});

test("the transfer of one answer is still going on when the next one changes plans", async (t) => {
  const { app, server, say, transfers, limits, quiet, shape, got, read, busy } = await setup(t);
  const free = await busy(), chat = await newChat(server);
  await say(chat, work({ "one.txt": "1" }), { auto_workspace: true });
  await until(() => app.store.get(chat).brought?.state === "waits");
  const { projects } = app.runs, deliver = projects.deliver.bind(projects);
  let open, held = 0;
  const gate = new Promise((resolve) => { open = resolve; });
  projects.deliver = async (id, how) => { if (id === chat && !held++) await gate; return deliver(id, how); };
  await free();
  await until(() => held);
  limits.claude.left = 1;
  await say(chat, work({ "two.txt": "2" }));
  await until(async () => (await shape(chat)).length === 3);
  open();
  await quiet();
  assert.deepEqual(await shape(chat), [["claude", "completed"], ["claude", "failed"], ["chatgpt", "completed"]]);
  assert.deepEqual([got("claude", "two.txt"), got("chatgpt", "Continue where the work stands")], [1, 1]);
  assert.deepEqual(transfers.flatMap(({ files }) => files).sort(), ["one.txt", "two.txt"], "each file goes over once");
  assert.deepEqual([read("one.txt"), read("two.txt"), app.store.get(chat).brought.state === "waits"], ["1", "2", false]);
});

test("a limit that only the comparison meets changes no plan: the answer is finished", async (t) => {
  const { app, server, project, drivers, say, quiet, shape, read, busy } = await setup(t);
  const free = await busy(), chat = await newChat(server);
  let asked = 0;
  drivers.claude.titles = async () => { asked += 1; return { k: "failed", code: "limit_reached", resets_at: (Date.now() + HOUR) / 1000 }; };
  const working = say(chat, work({ "a.txt": MINE }, 50), { auto_workspace: true });
  await until(() => app.store.get(chat)?.twin);
  fs.writeFileSync(path.join(project, "a.txt"), THEIRS);
  await working;
  await free();
  await quiet();
  assert.deepEqual([asked, await shape(chat), drivers.chatgpt.log.length, app.later.of(chat)], [1, [["claude", "completed"]], 0, null]);
  assert.deepEqual([read("a.txt"), app.store.get(chat).brought.clash], [THEIRS, ["a.txt"]], "the person decides, as ever");
});
