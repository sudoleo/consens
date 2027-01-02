/** What a chat shows as Full Auto and what its commands may do are one thing, whoever works, on whichever system and wherever. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { claudePermission, codexRequest } from "../../connect/asking.mjs";
import { commandMode } from "../../connect/policy.mjs";
import { say as words } from "../../connect/text.mjs";
import { granted, newChat, question, until } from "./helpers.mjs";

const PLANS = { claude: "plan:claude:opus", chatgpt: "plan:chatgpt:gpt-test" };
const SYSTEMS = ["darwin", "win32", "linux"];

// A command that needs the rights of the person, as each provider program asks for it.
const command = {
  claude: options => claudePermission({ tool_name: "Bash", input: { command: "git push", dangerouslyDisableSandbox: true } }, options),
  chatgpt: options => codexRequest("item/commandExecution/requestApproval", { command: "git push", cwd: options.folder }, { ...options, patches: new Map(), tell() {} }),
};
const write = {
  claude: (file, options) => claudePermission({ tool_name: "Write", input: { file_path: file } }, options),
  chatgpt: (file, options) => codexRequest("item/fileChange/requestApproval", { itemId: "one" }, { ...options, patches: new Map([["one", [{ path: file }]]]), tell() {} }),
};
const went = said => ["allow", "accept"].includes(said.behavior || said.decision);

/** What comes of it: "runs", "asks" the person, or "locked" with the reasons that stand in the chat. */
async function tried(provider, run, { commands, access, workspace: folder }) {
  let asked = false;
  const reasons = [], options = {
    commands, access, folder, there: () => true, emit: ({ reason }) => reasons.push(reason),
    hold: async request => { if (request.inside || run.holds.known(request)) return run.holds.ask(request); asked = true; return { action: "deny" }; },
  };
  // Without commands the provider program has no tool for them, so it cannot even ask.
  const ran = Boolean(commands) && went(await command[provider](options));
  return { how: ran ? "runs" : asked ? "asks" : "locked", reasons, options };
}

/** A project chat with Full Auto "on", "off" or "unconfirmed" at the computer, which has work done in a copy or in the original. */
async function setup(t, { auto, original, access = "all" }) {
  const made = await granted(t, { most: access, letters: { settles: 0, again: 30 } });
  const { app, server, browser, folder, drivers } = made;
  if (auto === "unconfirmed") app.access.grant(access);
  else if (access === "folder") app.access.grant(access, true, 2);
  if (original) app.access.setOriginal(folder, browser.id);
  const project = { id: folder, access, ...(auto === "off" ? { auto: false } : { follow_auto: true, consent: 2 }) };
  const say = (chat, text, more = {}) => browser.send(server, "POST /agent", question(chat, text, { project, ...more }));
  const main = await newChat(server);
  await say(main, "coordinate", { coordinates: true });
  const at = async (chat, provider) => {
    const run = await until(() => { const one = app.runs.running.get(chat); return one?.begun && one; });
    return { run, opened: drivers[provider].log.at(-1) };
  };
  const quiet = () => until(() => !app.runs.running.size && !app.letters.waking.size && !app.letters.timers.size && !app.coordination.bringing.size);
  const task = async (provider, system) => {
    const title = `${provider} ${system}`;
    await say(main, `use ${JSON.stringify([["start_chat", { title, task: "think hush", model: PLANS[provider], ...(original ? { own_copy: false } : {}) }]])}`);
    const { id } = await until(() => [...app.store.chats.values()].find(chat => chat.title === title));
    return { id, ...await at(id, provider) };
  };
  // What the person reads of it in that chat.
  const read = (run, reasons) => [...reasons.map(reason => words(`block.${reason}`, "en")), ...(run.turn.agent_activity || []).filter(({ id }) => id.startsWith("blocked-")).map(({ text }) => text)];
  const shown = async id => (({ auto: one, follow_auto: all }) => Boolean(one || all))((await server.ask("GET", "/bookmarks")).json.bookmarks.find(one => one.id === id).project);
  return { ...made, main, say, at, task, quiet, shown, read, on: system => { app.runs.commands = (provider, level) => commandMode({ provider, access: level, sandbox: true, platform: system }); } };
}

for (const original of [false, true]) for (const auto of ["on", "off", "unconfirmed"]) {
  test(`a task in ${original ? "the original" : "a copy"} with Full Auto ${auto} does what it shows`, async t => {
    const one = await setup(t, { auto, original });
    const expected = auto === "on" ? "runs" : original ? "asks" : "locked";
    for (const system of SYSTEMS) for (const provider of Object.keys(PLANS)) {
      const row = `${provider}, ${system}`;
      one.on(system);
      const { id, run, opened } = await one.task(provider, system);
      const { how, reasons, options } = await tried(provider, run, opened);
      assert.equal(how, expected, row);
      assert.equal(await one.shown(id), how === "runs", row);
      assert.equal(opened.instructions.includes("The person switched on Full Auto for this chat"), how === "runs" && opened.access === "folder", row);
      if (!original) {
        // As in any other chat in a folder: its file tools stay there, whatever its commands may do.
        assert.equal(opened.access, "folder", row);
        assert.equal(opened.commands, how === "runs" ? commandMode({ provider, access: "folder", sandbox: true, platform: system }) : provider === "claude" && system === "darwin" ? "confined" : "", row);
        assert.notEqual(opened.workspace, one.project, row);
        fs.writeFileSync(path.join(one.project, "a.txt"), "theirs");
        assert.equal(went(await write[provider](path.join(one.project, "a.txt"), options)), false, row);
      }
      const said = one.read(run, reasons).filter(text => /Full Auto/.test(text));
      assert.equal(said.length, how === "locked" ? 1 : 0, row);
      if (how === "locked") assert.match(said[0], /Turn it on under \+ and send a message afterwards|Schalte es unter \+ ein und schick danach eine Nachricht/, row);
      one.app.runs.stop(id, run.request);
      await one.quiet();
    }
  });
}

for (const auto of ["on", "off", "unconfirmed"]) test(`a project chat with Full Auto ${auto} has no command outside the sandbox`, async t => {
  const one = await setup(t, { auto });
  for (const system of SYSTEMS) for (const provider of Object.keys(PLANS)) {
    const row = `${provider}, ${system}`;
    one.on(system);
    one.say(one.main, "think hush", { model_id: PLANS[provider] });
    const { run, opened } = await one.at(one.main, provider);
    const { how, reasons, options } = await tried(provider, run, opened);
    assert.deepEqual([how, opened.access, opened.commands], ["locked", "folder", provider === "claude" && system === "darwin" ? "confined" : ""], row);
    assert.equal(await one.shown(one.main), auto === "on", row);
    assert.equal(went(await write[provider](path.join(one.project, "a.txt"), options)), false, row);
    // That holds whatever its Full Auto is, so nothing asks for the switch.
    assert.deepEqual(one.read(run, reasons).filter(text => /Turn it on|Schalte es/.test(text)), [], row);
    if (opened.commands) assert.deepEqual(reasons, ["project"], row);
    one.app.runs.stop(one.main, run.request);
    await one.quiet();
  }
});

for (const provider of Object.keys(PLANS)) test(`a task with ${provider} loses its commands with the next step when its chat or the computer takes Full Auto back`, async t => {
  for (const ends of [one => one.app.runs.setAuto(one.main, false), one => one.app.access.grant("folder", false, 2)]) {
    const one = await setup(t, { auto: "on", access: "folder" });
    one.on("darwin");
    const { id, run, opened } = await one.task(provider, "darwin");
    assert.equal((await tried(provider, run, opened)).how, "runs");
    ends(one);
    assert.equal(await one.shown(id), false);
    const { how, reasons } = await tried(provider, run, opened);
    assert.deepEqual([how, reasons], ["locked", ["task"]]);
    one.app.runs.stop(id, run.request);
    await one.quiet();
  }
});

test("why a task may not stands in its chat for good, and hides no step in the list", async t => {
  const one = await setup(t, { auto: "off" });
  one.on("darwin");
  const { id, run } = await one.task("chatgpt", "darwin");
  const kept = reason => run.turn.agent_activity.find(({ id }) => id === `blocked-${reason}/note`);
  // ChatGPT has no command at all there, so that is said from the start.
  assert.equal(kept("task").stays, true);
  assert.equal(one.app.runs.tasks.describe(id).said, undefined);
  for (const [reason, stays] of [["order", true], ["rest", true], ["read", undefined], ["command", undefined]]) {
    one.app.runs.blocked(run, reason);
    assert.equal(kept(reason).stays, stays, reason);
  }
  one.app.runs.stop(id, run.request);
  await one.quiet();
});

test("an answer in a task that began without Full Auto does not get it while it works, and says so", async t => {
  const one = await setup(t, { auto: "off" });
  one.on("darwin");
  const { id, run, opened } = await one.task("claude", "darwin");
  one.app.runs.setAuto(id, true, one.browser.id);
  const { how, reasons } = await tried("claude", run, opened);
  assert.deepEqual([how, reasons], ["locked", ["order"]]);
  one.app.runs.stop(id, run.request);
  await one.quiet();
  // The next message of the person has it.
  one.say(id, "think hush", { project: { id: one.folder, access: "all", auto: true, consent: 2 } });
  const next = await one.at(id, "claude");
  assert.equal((await tried("claude", next.run, next.opened)).how, "runs");
  one.app.runs.stop(id, next.run.request);
  await one.quiet();
});

test("a message another chat may not hand Full Auto with runs without it, and says why", async t => {
  const one = await setup(t, { auto: "on" });
  one.on("linux");
  const { id, run } = await one.task("claude", "linux");
  one.app.runs.stop(id, run.request);
  await one.quiet();
  const work = one.say(one.main, "think hush");
  const { run: main } = await one.at(one.main, "claude");
  main.tamed = true;
  assert.equal(await one.app.letters.send(main, id, "think hush"), "goes_on");
  one.app.runs.stop(one.main, main.request);
  await work;
  const { run: woken, opened } = await one.at(id, "claude");
  const { how } = await tried("claude", woken, opened);
  assert.equal(how, "locked");
  assert.match(one.read(woken, []).join(), /hast du nicht selbst gestartet|didn’t start this reply yourself/);
  one.app.runs.stop(id, woken.request);
  await one.quiet();
  assert.equal(await one.shown(id), true);
});
