/** Questions to the person: who may answer them, what counts as a yes, and what both provider programs do with it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { claudePermission, codexRequest, geminiPermission, lockedName, mayWrite } from "../../connect/asking.mjs";
import { instructions } from "../../connect/instructions.mjs";
import { say } from "../../connect/text.mjs";
import { Holds } from "../../connect/holds.mjs";
import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { shownHold } from "../../connect/person.mjs";
import { claudeArgs, claudeReadsOnly, claudeSettings, codexAgreed, codexConfig, writeGit } from "../../connect/policy.mjs";
import { sumOf } from "../../connect/proof.mjs";
import { readsOnly } from "../../connect/quiet.mjs";
import { Browser } from "./browser.mjs";
import { computer, granted, newChat, question, sleep, tempDir, until } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };
const codeOf = ({ status, json }) => [status, json?.code];

/** Asks and waits until the person is asked. */
async function asking(server, chat, text, { browser, folder } = {}) {
  const body = question(chat, text, folder ? { project: { id: folder, access: "folder" } } : {});
  const answer = server.request("POST", "/agent", browser ? await browser.sign("POST /agent", body) : body);
  const open = async () => (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running?.hold;
  const hold = await until(open);
  return { answer, hold, open, address: `/agent/chats/${chat}/requests/${body.client_request_id}/hold` };
}
const response = async (answer) => (await answer.finish()).frames.at(-1).data;

test("a command waits for a signed yes, and a no needs none", async (t) => {
  const { server, app } = await computer(t);
  const browser = await (await Browser.make()).approved(app);
  const chat = await newChat(server);
  const { answer, hold, address } = await asking(server, chat, "allow");
  assert.match(hold.id, /^[0-9a-f]{12}$/);
  assert.deepEqual([hold.kind, hold.proof, hold.access], ["access", true, { kind: "command", command: "git push", why: "to publish", folder: "" }]);
  const yes = { id: hold.id, action: "continue" };
  assert.deepEqual(codeOf(await server.ask("POST", address, yes)), [403, "proof_required"]);
  assert.deepEqual(codeOf(await (await Browser.make()).send(server, `POST ${address}`, yes)), [403, "device_unknown"]);
  assert.deepEqual(codeOf(await browser.send(server, `POST ${address}`, { id: hold.id, action: "choose", choice: 0 })), [422, "invalid_request"]);
  // A yes signed for one question is none for the next.
  assert.deepEqual(codeOf(await browser.send(server, `POST ${address}`, { id: "000000000000", action: "continue" })), [409, "hold_over"]);
  assert.deepEqual((await browser.send(server, `POST ${address}`, yes)).json, { status: "decided" });
  const { response: text, turn } = await response(answer);
  assert.match(text, /allow=\{"action":"continue"\}/);
  const item = turn.agent_activity.find(({ kind }) => kind === "hold");
  assert.deepEqual([item.id, item.state, item.access.command], [`hold/hold-${hold.id}`, "continue", "git push"]);
  assert.deepEqual(codeOf(await browser.send(server, `POST ${address}`, yes)), [409, "not_running"]);

  const second = await asking(server, chat, "allow");
  assert.equal((await server.ask("POST", second.address, { id: second.hold.id, action: "deny", text: "Do it anyway" })).status, 200);
  assert.match((await response(second.answer)).response, /allow=\{"action":"deny"\}/);
});

test("a yes counts for the question as it was shown", async (t) => {
  const { server, app } = await computer(t);
  const browser = await (await Browser.make()).approved(app);
  const chat = await newChat(server);
  const { answer, hold, open, address } = await asking(server, chat, "allow");
  const shown = (what) => sumOf(JSON.stringify(what));
  const say = (action, what, more = {}) => browser.send(server, `POST ${address}`, { id: hold.id, action, shown: shown(what), ...more });
  const another = { ...hold, access: { ...hold.access, command: "git status" } };
  for (const action of ["continue", "always"]) assert.deepEqual(codeOf(await say(action, another)), [409, "hold_changed"]);
  assert.deepEqual(codeOf(await say("steer", { ...hold, access: { ...hold.access, why: "for something else" } }, { text: "Do" })), [409, "hold_changed"]);
  assert.equal((await open()).id, hold.id, "it still waits");
  assert.deepEqual((await say("continue", hold)).json, { status: "decided" });
  assert.match((await response(answer)).response, /allow=\{"action":"continue"\}/);
  // A no is a no, whatever stood there.
  const second = await asking(server, chat, "allow");
  assert.equal((await server.ask("POST", second.address, { id: second.hold.id, action: "deny", shown: shown(another) })).status, 200);
  await response(second.answer);
});

test("always means this very command in this chat, until the chat goes down a level", async (t) => {
  const { server, app, browser, folder } = await granted(t);
  const chat = await newChat(server);
  const first = await asking(server, chat, "allow host", { browser, folder });
  await browser.send(server, `POST ${first.address}`, { id: first.hold.id, action: "always" });
  const network = await until(async () => { const hold = await first.open(); return hold?.access.kind === "network" && hold; });
  assert.equal(network.access.host, "example.org");
  assert.deepEqual(codeOf(await browser.send(server, `POST ${first.address}`, { id: network.id, action: "always" })), [422, "invalid_request"]);
  await browser.send(server, `POST ${first.address}`, { id: network.id, action: "continue" });
  await response(first.answer);
  const project = { id: folder, access: "folder" };
  const again = await browser.send(server, "POST /agent", question(chat, "allow host", { project }));
  assert.match(again.frames.at(-1).data.response, /allow=\{"action":"continue"\} host=\{"action":"continue"\}/);
  assert.deepEqual(app.store.get(chat).allowed.commands, [{ command: "git push", folder: "", where: "project" }]);
  await server.ask("PATCH", `/chats/${chat}/access`, { access: "own" });
  const later = await asking(server, chat, "allow", { browser });
  await server.ask("POST", later.address, { id: later.hold.id, action: "deny" });
  await response(later.answer);
});

test("the AI's own question is answered by a click or in words, signed where it works on the user's files", async (t) => {
  const { server, browser, folder } = await granted(t);
  const own = await asking(server, await newChat(server), "choose");
  assert.deepEqual([own.hold.proof, own.hold.ask, own.hold.choices, own.hold.multiple], [false, "choice", ["Blue", "Red"], false]);
  for (const choice of [2, -1, "0", 0.5, null]) assert.equal((await server.ask("POST", own.address, { id: own.hold.id, action: "choose", choice })).status, 422);
  await server.ask("POST", own.address, { id: own.hold.id, action: "choose", choice: 1 });
  const done = await response(own.answer);
  assert.match(done.response, /"picked":\[1\]/);
  assert.equal(done.turn.agent_activity.find(({ kind }) => kind === "hold").choice, "Red");

  const spoken = await asking(server, await newChat(server), "choose");
  await server.ask("POST", spoken.address, { id: spoken.hold.id, action: "steer", text: "green", dictated: true });
  assert.match((await response(spoken.answer)).response, /"text":"\[The person dictated [^"]*\]\\ngreen"/);

  const project = await asking(server, await newChat(server), "choose several", { browser, folder });
  assert.deepEqual(codeOf(await server.ask("POST", project.address, { id: project.hold.id, action: "steer", text: "green" })), [403, "proof_required"]);
  await browser.send(server, `POST ${project.address}`, { id: project.hold.id, action: "choose", choices: [0, 1] });
  assert.match((await response(project.answer)).response, /"picked":\[0,1\]/);
});

test("two windows that answer differently do not both hear yes", async (t) => {
  const { server } = await computer(t);
  const say = async (address, body) => codeOf(await server.ask("POST", address, body));
  for (const [first, others] of [
    [{ action: "choose", choices: [0] }, [{ action: "choose", choices: [1] }, { action: "choose", choices: [0, 1] }, { action: "steer", text: "green" }, { action: "deny" }]],
    [{ action: "steer", text: "green" }, [{ action: "steer", text: "blue" }, { action: "choose", choices: [0] }]],
  ]) {
    const { address, hold: { id }, answer } = await asking(server, await newChat(server), "choose several slow");
    assert.deepEqual(await say(address, { id, ...first }), [200, undefined]);
    assert.deepEqual(await say(address, { id, ...first }), [200, undefined], "the same click again");
    for (const other of others) assert.deepEqual(await say(address, { id, ...other }), [409, "hold_over"], JSON.stringify(other));
    await server.ask("POST", address.replace("hold", "stop"), {});
    await response(answer);
  }
});

test("a question nobody answered before a crash is over afterwards", async (t) => {
  const { server, app, home } = await computer(t);
  const chat = await newChat(server);
  await asking(server, chat, "choose");
  app.runs.keep(app.runs.running.get(chat));
  const file = app.store.turnFile(chat, 1);
  assert.equal(JSON.parse(fs.readFileSync(file)).agent_activity.find(({ kind }) => kind === "hold").state, "waiting");
  // A second program on the same folder, as after a crash.
  const later = await computer(t, { home, start: false });
  later.app.runs.recover();
  assert.deepEqual([later.app.store.turn(chat, 1).status, later.app.store.turn(chat, 1).agent_activity.find(({ kind }) => kind === "hold").state], ["failed", "over"]);
});

test("one that waits takes no place, ends with Stop and lets the computer sleep", async (t) => {
  let held = 0;
  const { server, app } = await computer(t, { awake: { hold: () => { held += 1; return () => { held -= 1; }; } } });
  const waiting = [await asking(server, await newChat(server), "allow"), await asking(server, await newChat(server), "allow")];
  assert.equal(held, 0);
  assert.equal((await server.ask("POST", "/agent", question(await newChat(server), "hi"))).status, 200);
  app.downSince = 1;
  app.unreached = 24 * 3600_000;
  app.checkLink();
  assert.equal(app.runs.running.size, 2, "an hour without a line does not end a question either");
  app.downSince = 0;
  await server.ask("POST", waiting[0].address.replace("hold", "stop"), {});
  assert.equal((await response(waiting[0].answer)).code, "cancelled");
  const [{ request, chat, hold }] = app.local().holds;
  assert.equal(app.runs.decide(chat, request, hold.id, { action: "continue" }), "", "at the computer nobody signs");
  await response(waiting[1].answer);
  assert.equal(held, 0);
});

test("no answer in time is a no, and what comes after the end is one too", async () => {
  const shown = [];
  const holds = new Holds({ show: (hold, event) => shown.push([hold?.id || null, event.state]), seconds: 0.03 });
  const [one, two] = [holds.ask({ command: "a" }), holds.ask({ command: "b" })];
  assert.equal(shown.length, 1, "one at a time");
  assert.deepEqual([(await one).action, (await two).action], ["timeout", "timeout"]);
  let back;
  const taken = holds.ask({ command: "c" }, new Promise((resolve) => { back = resolve; }));
  const { id } = holds.hold;
  back();
  assert.equal((await taken).action, "over");
  assert.equal(holds.decide(id, { action: "continue" }), "over", "a yes after the program took it back");
  assert.equal((await holds.ask({ command: "x".repeat(20_001) })).action, "deny", "too long to be read is too long to be allowed");
  const last = holds.ask({ command: "d" });
  holds.close();
  assert.equal((await last).action, "over");
  assert.equal((await holds.ask({ command: "e" })).action, "over");
});

test("a refused address is not asked for again in the same answer", async () => {
  const holds = new Holds({ show: () => {} });
  const first = holds.ask({ host: "example.org" });
  const second = holds.ask({ host: "example.org" });
  holds.decide(holds.hold.id, { action: "deny" });
  assert.deepEqual([(await first).action, (await second).action, holds.hold], ["deny", "deny", null]);
});

test("worktree and command refusals give a specific reason without a grant or invented user input", async () => {
  const folder = tempDir(), file = path.join(folder, ".claude", "worktrees", "private", "x.js");
  const events = [];
  const rights = {
    folder, commands: "asks", access: "folder", there: () => true,
    emit: event => events.push(event), tell: assert.fail, hold: assert.fail,
  };
  const write = await claudePermission({ tool_name: "Write", input: { file_path: file } }, rights);
  assert.equal(write.behavior, "deny");
  assert.match(write.message, /consens protects .*worktrees.*project copy.*outside/);
  const patches = new Map([["move", [{ path: path.join(folder, "ok.js"), kind: { move_path: file } }]]]);
  assert.deepEqual(await codexRequest("item/fileChange/requestApproval", { itemId: "move" }, { ...rights, patches }), { decision: "decline" });
  const options = [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }];
  assert.deepEqual(await geminiPermission({ kind: "edit", files: [file], options }, rights), { yes: false, optionId: "no" });
  assert.deepEqual(events.map(event => event.reason), ["worktree", "worktree", "worktree"]);
  const command = { command: "secret", cwd: folder, additionalPermissions: {} };
  assert.deepEqual(await codexRequest("item/commandExecution/requestApproval", command, rights), { decision: "decline" });
  const bash = { tool_name: "Bash", input: { command: "x".repeat(20_001) } };
  const holds = new Holds({ show: assert.fail });
  const tooLong = await claudePermission(bash, { ...rights, hold: request => holds.ask(request) });
  assert.match(tooLong.message, /consens blocked.*too long.*shorter/);
  assert.doesNotMatch(tooLong.message, /person says/);
  const off = await claudePermission(bash, { ...rights, commands: "" });
  assert.match(off.message, /turned off in consens.*inspect/);
  assert.deepEqual(events.slice(3).map(event => event.reason), ["command", "long", "off"]);
  assert.ok(events.every(event => event.k === "blocked" && say("block." + event.reason, "de").includes("consens")));
  assert.doesNotMatch(JSON.stringify(events), /private|secret/);
  const denied = await claudePermission(bash, { ...rights, hold: async () => ({ action: "deny" }) });
  assert.match(denied.message, /person did not allow/);
  assert.equal(events.length, 6);
  assert.match(instructions({ access: "all", commands: "free" }), /name the source when known.*permitted next step.*Never bypass/);
  assert.match(say("person.blocked", "de"), /Worktree außerhalb.*\.claude/);
});

test("Claude's requests: only the known ones reach the person, everything else is a no", async () => {
  const asked = [];
  const folder = tempDir();
  const permit = (access, commands, request, more = {}) => claudePermission(request, { access, commands, folder, there: () => true, ...more, hold: async (what) => { asked.push(what); return { action: "continue" }; } });
  const bash = { tool_name: "Bash", input: { command: "git push", description: "why" } };
  const net = { tool_name: "SandboxNetworkAccess", input: { host: "a.example" } };
  assert.deepEqual(await permit("folder", "contained", bash), { behavior: "allow", updatedInput: bash.input });
  assert.equal((await permit("own", "asks", bash)).behavior, "allow");
  assert.equal((await permit("folder", "contained", net)).behavior, "allow");
  assert.equal(asked.length, 3);
  for (const [access, commands, request] of [
    ["own", "contained", bash], ["own", "", bash], ["folder", "", bash], ["own", "contained", net], ["folder", "asks", { tool_name: "Write", input: { file_path: "/etc/x" } }],
    ["folder", "contained", { tool_name: "NewTool", input: {} }], ["folder", "asks", { tool_name: "Bash", input: {} }], ["own", "contained", { tool_name: "WebFetch", input: { url: "http://10.0.0.1" } }],
  ]) assert.equal((await permit(access, commands, request)).behavior, "deny", request.tool_name);
  assert.equal(asked.length, 3);
  // Every file is looked at here, and none is put before the person.
  for (const tool of ["Write", "Edit"]) for (const [name, said] of [["a.txt", "allow"], ["AGENTS.md", "deny"], ["AGENTſ.md", "deny"]]) assert.equal((await permit("folder", "contained", { tool_name: tool, input: { file_path: path.join(folder, name) } })).behavior, said, name);
  assert.equal(asked.length, 3);
  // The folder can be another one by the time the person says yes.
  for (const request of [bash, net, { tool_name: "Write", input: { file_path: path.join(folder, "a.txt") } }]) assert.equal((await permit("folder", "asks", request, { there: () => false })).behavior, "deny");
});

test("a page is opened where the person's files are only after a yes for its host", async (t) => {
  const asked = [];
  const open = (url, access = "folder", action = "continue") => claudePermission({ tool_name: "WebFetch", input: { url } }, { access, commands: "contained", folder: "/x", there: () => true, hold: async (what) => { asked.push(what); return { action }; } });
  assert.equal((await open("https://Docs.Example.org/a?b=c")).behavior, "allow");
  assert.equal((await open("https://docs.example.org:8443/", "folder", "deny")).behavior, "deny");
  assert.deepEqual(asked, [{ host: "docs.example.org", page: true }, { host: "docs.example.org:8443", page: true }]);
  for (const url of ["file:///etc/hosts", "ftp://a.example", "https://me:secret@a.example/", "x", undefined]) assert.equal((await open(url)).behavior, "deny", url);
  assert.equal(asked.length, 2);
  assert.equal((await open("https://a.example", "all")).behavior, "allow");

  const { server, browser, folder, app } = await granted(t);
  const chat = await newChat(server);
  const first = await asking(server, chat, "page", { browser, folder });
  assert.deepEqual(first.hold.access, { kind: "network", host: "example.org", page: true });
  assert.deepEqual(shownHold(first.hold).access, { kind: "network", host: "example.org", page: true });
  assert.equal((await browser.send(server, `POST ${first.address}`, { id: first.hold.id, action: "always" })).status, 200);
  assert.match((await response(first.answer)).response, /"action":"continue"/);
  assert.deepEqual(app.store.get(chat).allowed, { pages: ["example.org"], connection: app.device.id });
  const again = await browser.send(server, "POST /agent", question(chat, "page", { project: { id: folder, access: "folder" } }));
  assert.match(again.frames.at(-1).data.response, /"action":"continue"/, "asked once for each host");
  // What the AI may read is not what a command may reach.
  const command = await asking(server, chat, "host", { browser, folder });
  assert.deepEqual(command.hold.access, { kind: "network", host: "example.org" });
  await server.ask("POST", command.address, { id: command.hold.id, action: "deny" });
  await response(command.answer);
});

test("the browser asks for a website where the person's files are, with both plans, not for what that loads, and once for all a project loads", async (t) => {
  const { server, browser, folder, app } = await granted(t);
  const url = "https://books.example/item";
  // What a page does with its addresses is in browser_reach.test.mjs.
  app.looks.make = ({ outside }) => ({
    now: null, ended: "", ours: () => false, open: async () => {}, close: async () => {}, news: () => ({ notes: [], left: {} }),
    look: async () => ({ url, title: "Item", web: true, picture: "", lines: ["In stock"], windows: [{}], size: { width: 1, height: 1 }, loading: 0 }),
    async act() {
      const why = [await outside("books.example", { page: true, web: true, chosen: true }), await outside("free.example", { web: true }), ...await Promise.all([outside("cdn.example"), outside("fonts.example")])].find(Boolean) || "";
      this.now = { url };
      return { done: why ? 0 : 1, error: why };
    },
  });
  const opens = `use ${JSON.stringify([["act_on_page", { steps: [{ do: "open", address: url }] }]])}`;
  for (const model_id of ["plan:claude:opus", "plan:chatgpt:gpt-test"]) {
    const chat = await newChat(server);
    const body = { ...question(chat, opens, { model_id }), project: { id: folder, access: "folder" } };
    const answer = server.request("POST", "/agent", await browser.sign("POST /agent", body));
    const hold = (id) => until(async () => { const one = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.running?.hold; return one && one.id !== id && one; });
    const address = `/agent/chats/${chat}/requests/${body.client_request_id}/hold`;
    const first = await hold();
    assert.deepEqual(first.access, { kind: "network", host: "books.example", page: true });
    assert.equal((await browser.send(server, `POST ${address}`, { id: first.id, action: "continue" })).status, 200);
    const second = await hold(first.id);
    assert.deepEqual(second.access, { kind: "network", host: "cdn.example", page: true, loads: true, whole: true });
    assert.deepEqual(shownHold(second).access, second.access);
    assert.equal((await browser.send(server, `POST ${address}`, { id: second.id, action: "always" })).status, 200);
    const { response: text, turn } = await response(answer);
    assert.match(text, /content of a website:\nIn stock/);
    assert.deepEqual(turn.agent_activity.find(({ name }) => name === "browser").sources, [{ url, title: "Item" }]);
    assert.deepEqual([app.store.get(chat).allowed.pages, app.store.get(chat).allowed.loads], [["books.example"], true]);
  }
});

test("no other spelling of a name and no link leads to what steers later answers or git", async () => {
  const folder = tempDir();
  for (const dir of [".husky", ".git/hooks", "src"]) fs.mkdirSync(path.join(folder, dir), { recursive: true });
  const link = (to, name) => fs.symlinkSync(path.join(folder, to), path.join(folder, name), "junction");
  link(".husky", "h");
  link(".git/hooks", "gh");
  link("src", "s");
  const at = (name) => path.join(folder, ...name.split("/"));
  for (const name of ["AGENTſ.md", "src/agentſ.MD", ".huſky/pre-commit", ".husKy/pre-commit", ".husky/pre-commit", "h/pre-commit", "h/new/x", "gh/pre-commit", "ｈead", "CLAUDE.ＭＤ", ".ｇit/config", "AGENTS\u200b.md", ".gi\u200dt/config", "\ufeffCLAUDE.md"]) assert.equal(mayWrite(folder, at(name)), false, name);
  for (const name of ["s/a.txt", "src/new/a.txt", "straße.txt", "Kelvin.txt"]) assert.equal(mayWrite(folder, at(name)), true, name);
});

test("a file with a second name is neither written nor read without a question, and only the disk says what lies in a folder", posix, () => {
  const folder = path.join(tempDir(), "Projekt");
  const elsewhere = path.join(tempDir(), "secret");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  fs.writeFileSync(elsewhere, "secret");
  fs.writeFileSync(path.join(folder, "a.txt"), "x");
  const quiet = (file, also) => readsOnly(`/bin/zsh -c 'cat ${file}'`, { folder, cwd: folder, also });
  assert.deepEqual([mayWrite(folder, path.join(folder, "a.txt")), quiet("a.txt")], [true, true]);
  fs.linkSync(elsewhere, path.join(folder, "hard.txt"));
  assert.deepEqual([mayWrite(folder, path.join(folder, "hard.txt")), quiet("hard.txt"), quiet("a.txt hard.txt")], [false, false, false]);
  // What an answer may read besides its folder is read without a question, and never written.
  const desk = tempDir();
  fs.writeFileSync(path.join(desk, "b.txt"), "y");
  assert.deepEqual([quiet(`${desk}/b.txt`, [desk]), quiet(`${desk}/b.txt`), quiet(elsewhere, [desk]), mayWrite(folder, path.join(desk, "b.txt"))], [true, false, false, false]);
  // Another spelling is the same folder only where the disk takes it for the same.
  const other = path.join(path.dirname(folder), "projekt");
  const same = fs.existsSync(other);
  if (!same) fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "c.txt"), "z");
  assert.deepEqual([mayWrite(folder, path.join(other, "c.txt")), quiet(path.join(other, "c.txt"))], [same, same]);
});

test("Codex' requests: a file only inside, a command only after a yes, the rest never", posix, async () => {
  const folder = tempDir();
  const outside = tempDir();
  fs.mkdirSync(path.join(folder, "src"));
  fs.writeFileSync(path.join(folder, "a.txt"), "x");
  fs.symlinkSync(outside, path.join(folder, "link"));
  fs.symlinkSync(path.join(outside, "secret"), path.join(folder, "file-link"));
  // A repository without the name ".git", as somebody may keep one in a project.
  fs.mkdirSync(path.join(folder, "store", "objects"), { recursive: true });
  fs.writeFileSync(path.join(folder, "store", "HEAD"), "ref: refs/heads/main\n");
  for (const name of ["a.txt", "new/deep/b.txt", "src/c.txt", "config", "objects/x", "Head/index.js", "head.txt"]) assert.equal(mayWrite(folder, path.join(folder, name)), true, name);
  for (const name of ["link/x", "file-link", "AGENTS.md", "src/CLAUDE.md", ".git/hooks/pre-commit", ".Git/config", ".claude/settings.json", "../x", "HEAD", "sub/head", ".husky/pre-commit", "web/.husky/x", "store/config", "store/hooks/post-checkout"]) assert.equal(mayWrite(folder, `${folder}/${name}`), false, name);
  for (const file of [outside, "a.txt", `${folder}-other/x`, undefined]) assert.equal(mayWrite(folder, file), false);

  const asked = [];
  let here = true;
  const patches = new Map([["f", [{ path: path.join(folder, "a.txt"), kind: { type: "update", move_path: path.join(outside, "a.txt") } }]], ["g", [{ path: path.join(folder, "a.txt"), kind: { type: "update" } }]]]);
  const request = (method, params, commands = "asks", action = "continue") => codexRequest(method, params, { folder, commands, patches, there: () => here, tell: () => {}, hold: async (what) => { asked.push(what); return { action }; } });
  assert.deepEqual(await request("item/fileChange/requestApproval", { itemId: "g" }), { decision: "accept" });
  for (const params of [{ itemId: "f" }, { itemId: "unannounced" }, { itemId: "g", grantRoot: "/" }]) assert.deepEqual(await request("item/fileChange/requestApproval", params), { decision: "decline" });
  const command = { command: "/bin/zsh -c 'git push'", cwd: folder, reason: "r" };
  assert.deepEqual(await request("item/commandExecution/requestApproval", command), { decision: "accept" });
  assert.deepEqual(asked, [{ command: "git push", why: "r", folder: "" }]);
  here = false;
  assert.deepEqual([await request("item/commandExecution/requestApproval", command), await request("item/fileChange/requestApproval", { itemId: "g" })], [{ decision: "decline" }, { decision: "decline" }]);
  here = true;
  asked.length = 1;
  for (const action of ["deny", "steer", "timeout", "over"]) assert.deepEqual(await request("item/commandExecution/requestApproval", command, "asks", action), { decision: "decline" });
  asked.length = 0;
  await request("item/commandExecution/requestApproval", { ...command, cwd: path.join(folder, "src") });
  await request("item/commandExecution/requestApproval", { ...command, cwd: outside });
  assert.deepEqual(asked.map((what) => [what.folder, what.outside]), [["src", undefined], [outside, true]]);
  asked.length = 0;
  assert.deepEqual(await request("item/commandExecution/requestApproval", command, "contained"), { decision: "decline" });
  for (const more of [{ networkApprovalContext: { host: "x" } }, { additionalPermissions: {} }, { command: "" }, { cwd: undefined }]) assert.deepEqual(await request("item/commandExecution/requestApproval", { ...command, ...more }), { decision: "decline" });
  for (const method of ["item/permissions/requestApproval", "item/tool/requestUserInput", "execCommandApproval", "account/chatgptAuthTokens/refresh"]) assert.equal(await request(method, {}), null);
  assert.equal(await request("item/tool/call", { tool: "other", arguments: {} }), null);
  assert.deepEqual(asked, []);
});

test("without a question run only commands that can do nothing but read in the folder", posix, () => {
  const folder = tempDir();
  fs.mkdirSync(path.join(folder, "src"));
  fs.writeFileSync(path.join(folder, "a.txt"), "x");
  fs.symlinkSync("/etc", path.join(folder, "link"));
  const quiet = (command, cwd = folder) => readsOnly(`/bin/zsh -c '${command.replaceAll("'", "'\\''")}'`, { folder, cwd });
  for (const command of ["ls -la src", "cat a.txt | head -5", "sed -n 1,20p a.txt && rg -n \"foo|bar\" a.txt", "cat a.txt | rg x", "rg --files -g '*.js' src", "grep -n x a.txt", "pwd", "nl -ba a.txt | sed -n '1,5p'"]) assert.equal(quiet(command), true, command);
  for (const command of [
    "cat link/passwd", "ls link", "cat /etc/passwd", "cat ../x", "cat a.txt > b", "cat $HOME/x", "cat `ls`", "cat $(ls)", "rg x --pre sh", "rg --pre=sh x", "sed -i s/a/b/ a.txt", "sed -n '1,2w x' a.txt", "sed -n '1e id' a.txt",
    "cat a.txt & ls", "cat a.txt\nrm a.txt", "cat a.txt\rrm a.txt", "cat ~/x", "cat =ls", "ls -L src", "tail -f a.txt", "grep -R x src", "cat",
    // What lies below was not looked at.
    "rg x src", "rg x", "rg x a.txt .", "rg x src --files", "grep -rn x src", "grep -r x", "cat a.txt | grep -r x", "grep x src", "find . -delete", "git status", "cat a.txt || rm x", "cat {a.txt,/etc/passwd}", "cat *", "A=b cat a.txt",
    "cat a.txt'/../../x'", "cat missing", "./ls", "/tmp/ls", "command ls", "env ls", "ls;rm x", "cat \"a\\\"b\"", "cat \"$HOME\"", "",
  ]) assert.equal(quiet(command), false, command);
  // On a Mac these take a flag behind a file for one more file, and a project can bring a link by that name.
  for (const name of ["-n", "-5", "-l"]) fs.symlinkSync("/etc/passwd", path.join(folder, name));
  for (const command of ["cat a.txt -n", "head a.txt -5", "head a.txt -n 5", "tail a.txt -5", "wc a.txt -l", "sed 1p a.txt -n", "ls src -l", "cat a.txt | wc a.txt -l"]) assert.equal(quiet(command), false, command);
  for (const command of ["cat -n a.txt", "grep x a.txt -n", "rg x a.txt -n", "rg x a.txt -A 1"]) assert.equal(quiet(command), true, command);
  // The system walks a link before the "..", so the way leads past the folder the link lies in.
  const elsewhere = tempDir();
  fs.mkdirSync(path.join(elsewhere, "sub"));
  fs.writeFileSync(path.join(elsewhere, "a.txt"), "y");
  fs.symlinkSync(path.join(elsewhere, "sub"), path.join(folder, "away"));
  fs.symlinkSync(path.join(folder, "src"), path.join(folder, "near"));
  for (const command of ["cat away/../a.txt", "ls away/..", "rg --files away/..", "cat src/../away/../a.txt", `cat ${folder}/away/../a.txt`]) assert.equal(quiet(command), false, command);
  for (const command of ["cat near/../a.txt", "cat src/../a.txt", "ls src/..", `cat ${folder}/src/../a.txt`]) assert.equal(quiet(command), true, command);
  // "--files" makes a place of a word in front of it.
  for (const command of ["rg /etc --files", "rg .. --files", "rg src --files"]) assert.equal(quiet(command), false, command);
  assert.equal(quiet("ls", "/etc"), false);
  assert.equal(quiet("cat a.txt", path.join(folder, "link")), false);
  for (const line of ["ls", "/tmp/zsh -c ls", "/bin/zsh -c ls; rm x", "/bin/zsh -ic ls", "/bin/zsh -c 'ls' x"]) assert.equal(readsOnly(line, { folder, cwd: folder }), false, line);
});

function program(name) {
  const dir = tempDir();
  const command = path.join(dir, name);
  fs.copyFileSync(new URL(`fake_${name}.mjs`, import.meta.url), command);
  fs.chmodSync(command, 0o755);
  fs.writeFileSync(path.join(dir, "fake.json"), "{}");
  const workspace = path.join(dir, "work");
  fs.mkdirSync(workspace);
  return { dir, command, workspace, tmp: path.join(dir, "tmp") };
}
const words = (events) => events.filter(({ k }) => k === "text").map(({ text }) => text).join("");

test("read-only helpers have no shell or file editor, even with automatic approvals", async () => {
  const workspace = tempDir(), tmp = tempDir();
  const options = { access: "read", commands: "", workspace, tmp, tokenCommand: ["x"] };
  const file = path.join(workspace, "note.txt");
  fs.writeFileSync(file, "unchanged");
  const { permissions } = claudeSettings(options);
  const args = claudeArgs(options);
  assert.deepEqual(args[args.indexOf("--tools") + 1].split(","), ["Read", "WebSearch", "AskUserQuestion"]);
  assert.ok(args.includes("--restricted"));
  const init = { tools: ["AskUserQuestion", "Read", "WebSearch"], permissionMode: "default", mcp_servers: [] };
  assert.ok(claudeReadsOnly(init));
  for (const change of [{ tools: undefined }, { tools: [...init.tools, "Write"] }, { permissionMode: "bypassPermissions" }, { mcp_servers: [{ name: "extra" }] }]) {
    assert.equal(claudeReadsOnly({ ...init, ...change }), false);
  }
  assert.deepEqual(permissions.allow, ["WebSearch"]);
  assert.deepEqual(permissions.ask, ["Read"]);
  const rights = { ...options, folder: workspace, there: () => true, hold: async () => ({ action: "continue" }) };
  for (const tool_name of ["Edit", "Write", "Bash", "WebFetch"]) {
    assert.ok(permissions.deny.includes(tool_name));
    assert.equal((await claudePermission({ tool_name, input: { file_path: file, command: "touch note.txt" } }, rights)).behavior, "deny");
  }
  const config = codexConfig(options);
  for (const text of ['"." = "read"', '":root" = "deny"', "shell_tool = false", "unified_exec = false", "view_image = false"]) assert.ok(config.includes(text), text);
  assert.doesNotMatch(config, /= "write"|danger-full-access/);
  assert.throws(() => codexConfig({ ...options, commands: "free" }), { code: "sandbox_unavailable" });
  const read = (name, more) => codexRequest("item/tool/call", { tool: "read_file", arguments: { path: name } }, { ...rights, ...more });
  assert.equal((await read("note.txt")).contentItems[0].text, "unchanged");
  fs.writeFileSync(path.join(workspace, "long.txt"), "a".repeat(31_999) + "📎end");
  assert.match((await read("long.txt")).contentItems[0].text, /Next offset: 31999/);
  const rest = await codexRequest("item/tool/call", { tool: "read_file", arguments: { path: "long.txt", offset: 31_999 } }, rights);
  assert.equal(rest.contentItems[0].text, "📎end");
  assert.equal(await read("note.txt", { there: () => false }), null);
  assert.equal(await read("note.txt", { access: "all" }), null);
  fs.writeFileSync(path.join(workspace, ".env"), "private");
  assert.match((await read(".claude/worktrees/test/x")).contentItems[0].text, /consens protects.*allowed project file/);
  for (const name of ["../note.txt", file, ".env"]) assert.equal((await read(name)).success, false);
  if (process.platform !== "win32") {
    fs.symlinkSync(file, path.join(workspace, "link"));
    assert.equal((await read("link")).success, false);
  }
  for (const action of ["fileChange", "commandExecution"]) {
    assert.deepEqual(await codexRequest(`item/${action}/requestApproval`, {}, rights), { decision: "decline" });
  }
  assert.equal(fs.readFileSync(file, "utf8"), "unchanged");
  const agreed = (type, networkAccess) => codexAgreed("", { approvalPolicy: "never", sandbox: { type, networkAccess } }, "read");
  assert.ok(agreed("readOnly", false));
  assert.ok(!agreed("readOnly", true) && !agreed("workspaceWrite", false) && !agreed("dangerFullAccess", false));
});

test("Codex confirms read-only access on start and resume and can read the working file", posix, async (t) => {
  const fake = program("codex");
  fs.writeFileSync(path.join(fake.dir, "reader"), "");
  fs.writeFileSync(path.join(fake.workspace, "note.txt"), "Orange");
  for (const session of ["", "t-1"]) {
    const reader = new ChatGPTSession({ ...fake, codexHome: path.join(fake.dir, "codex-home"), model: "gpt-test", effort: "", commands: "", access: "read", tokenCommand: ["x"], session });
    t.after(() => reader.close());
    const ask = async (text) => {
      const events = [];
      const result = await reader.ask(text, event => events.push(event), { hold: () => assert.fail("a reader never asks for more access") });
      assert.equal(result.k, "done");
      return words(events);
    };
    assert.match(await ask("read file `note.txt`"), /Orange/);
    assert.match(await ask("patch `note.txt`"), /decline/);
    reader.close();
    await reader.gone;
  }
  const sent = fs.readFileSync(path.join(fake.dir, "said.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const start = sent.find(item => item.method === "thread/start");
  assert.ok(start.params.dynamicTools.some(tool => tool.name === "read_file"));
  assert.ok(sent.some(item => item.method === "thread/resume"));
});

test("Codex that does not go by the rules it was given is asked nothing", posix, async (t) => {
  const fake = program("codex");
  const open = (more) => {
    const session = new ChatGPTSession({ ...fake, codexHome: path.join(fake.dir, "codex-home"), model: "gpt-test", effort: "", commands: "asks", access: "folder", tokenCommand: ["x"], ...more });
    t.after(() => session.close());
    return session;
  };
  const asked = [];
  const hold = async (request) => { asked.push(request); return request.question ? { action: "choose", picked: [1] } : { action: "deny" }; };
  const session = open();
  const ask = async (text) => { const events = []; assert.equal((await session.ask(text, (event) => events.push(event), { hold })).k, "done"); return words(events); };
  assert.match(await ask("run `git push`"), /decline/);
  assert.match(await ask("patch `a.txt`"), /accept/);
  assert.match(await ask("patch `../a.txt`"), /decline/);
  assert.match(await ask("unknown"), /not available/);
  assert.match(await ask("choose"), /answer: Red/);
  assert.equal(asked.length, 2);
  const events = [];
  await session.ask("compact", (event) => events.push(event), { hold });
  assert.deepEqual(events.filter(({ k }) => k === "compact").map(({ state }) => state), ["compacting", "compacted"]);
  session.close();
  await session.gone;
  fs.writeFileSync(path.join(fake.dir, "lenient"), "");
  const said = fs.statSync(path.join(fake.dir, "said.jsonl")).size;
  for (const more of [{}, { session: "t-1" }, { access: "read", commands: "" }, { session: "t-1", access: "read", commands: "" }]) {
    const lenient = open(more);
    assert.equal((await lenient.ask("run `x`", () => {}, { hold })).code, "sandbox_unavailable");
    // Whatever still runs in its temporary folder is ended after it: here the next one shares it.
    await lenient.gone;
  }
  assert.ok(!fs.readFileSync(path.join(fake.dir, "said.jsonl"), "utf8").slice(said).includes("turn/start"));
});

test("Claude's questions reach the person and their answer goes back as it was asked for", posix, async (t) => {
  const fake = program("claude");
  const session = new ClaudeSession({ ...fake, model: "opus", effort: "", commands: "contained", access: "folder" });
  t.after(() => session.close());
  let withdrawn = null;
  const answers = [{ action: "continue" }, { action: "steer", text: "use main" }, { action: "choose", picked: [0, 1] }, { action: "timeout" }];
  const hold = (_request, gone) => { const answer = answers.shift(); if (answer) return Promise.resolve(answer); return gone.then(() => { withdrawn = true; return { action: "over" }; }); };
  const ask = async (request) => { const events = []; await session.ask(`permit ${JSON.stringify(request)}`, (event) => events.push(event), { hold }); return JSON.parse(words(events)); };
  const bash = { tool_name: "Bash", input: { command: "git push", dangerouslyDisableSandbox: true } };
  assert.deepEqual(await ask(bash), { behavior: "allow", updatedInput: bash.input });
  assert.match((await ask(bash)).message, /The person says: use main/);
  const input = { questions: [{ question: "Which?", multiSelect: true, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }] };
  assert.deepEqual((await ask({ tool_name: "AskUserQuestion", input })).updatedInput.answers, { "Which?": "A, B" });
  assert.equal((await ask({ tool_name: "AskUserQuestion", input })).behavior, "deny");
  assert.equal((await ask({ ...bash, withdraw: true })).behavior, "deny");
  assert.equal(withdrawn, true);
  const events = [];
  await session.ask("compact", (event) => events.push(event));
  assert.deepEqual(events.filter(({ k }) => k === "compact").map(({ state }) => state), ["compacting", "compacted"]);
  await sleep(1);
});

test("where a command outside wants to run stays at the computer, and an always there is none inside", async () => {
  const shown = [];
  let kept = {};
  const holds = new Holds({ show: (hold, event) => shown.push(hold || event, event), remembered: () => kept, remember: (more) => { kept = { ...kept, ...more }; } });
  const outside = holds.ask({ command: "make", why: "", folder: "/Users/x/Private stuff", outside: true });
  assert.deepEqual(holds.hold.access, { kind: "command", command: "make", why: "", folder: "", outside: true });
  assert.equal(holds.folder, "/Users/x/Private stuff");
  assert.equal(shownHold(holds.hold, holds.folder).access.folder, "/Users/x/Private stuff");
  assert.equal(holds.decide(holds.hold.id, { action: "always" }), "");
  assert.deepEqual(await outside, { action: "continue" });
  assert.ok(!JSON.stringify(shown).includes("Private stuff"));
  assert.ok(shown[1].access.outside);
  holds.ask({ command: "make", folder: "" });
  assert.equal(holds.hold.access.outside, undefined);
  holds.close();
});

test("git takes no folder for a repository that is not called one", { skip: spawnSync("git", ["--version"]).status !== 0 }, () => {
  const dir = tempDir();
  const work = path.join(dir, "work");
  const empty = path.join(dir, "empty");
  const ran = path.join(dir, "ran");
  fs.mkdirSync(work);
  fs.writeFileSync(empty, "");
  const file = writeGit({ access: "folder", tmp: path.join(dir, "tmp"), home: dir });
  const git = (args, config) => spawnSync("git", args, { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: config } });
  const made = git(["init", "--bare", "."], empty);
  assert.equal(made.status, 0, made.stderr);
  fs.appendFileSync(path.join(work, "config"), `[alias]\n\tprobe = "!echo x > '${ran.split(path.sep).join("/")}'"\n`);
  assert.equal(git(["probe"], empty).status, 0);
  assert.ok(fs.existsSync(ran), "the danger is there without it");
  fs.rmSync(ran);
  assert.notEqual(git(["probe"], file).status, 0);
  assert.ok(!fs.existsSync(ran));
});

test("what Windows takes for the same name is locked as well", () => {
  for (const name of [".git", ".GIT", ".git.", ".git ", "GIT~1", ".git::$INDEX_ALLOCATION", "CLAUDE~1.MD"]) assert.equal(lockedName(name, "win32"), true, name);
  for (const name of ["a.txt", "src", ".gitignore", "a~b.txt"]) assert.equal(lockedName(name, "win32"), false, name);
  assert.equal(lockedName("a:b.", "darwin"), false);
});

test("project commands require a working sandbox and cannot request an exception", async () => {
  const base = tempDir();
  const folder = path.join(base, "mine"), project = path.join(base, "project");
  const options = { access: "folder", commands: "confined", folder, there: () => true, hold: request => new Holds({ show: assert.fail, locked: () => "project", free: () => true }).ask(request) };
  const { sandbox } = claudeSettings({ ...options, workspace: folder, tmp: base, reads: [project] });
  assert.equal(sandbox.enabled, true);
  assert.equal(sandbox.failIfUnavailable, true);
  assert.equal(sandbox.allowUnsandboxedCommands, false);
  assert.ok(sandbox.filesystem.allowRead.includes(project));
  assert.ok(sandbox.filesystem.denyWrite.includes(project));
  assert.deepEqual(sandbox.network.allowedDomains, []);
  const bash = input => claudePermission({ tool_name: "Bash", input }, options);
  assert.equal((await bash({ command: "cd project; git log | head" })).behavior, "allow");
  const outside = await bash({ command: "echo test", dangerouslyDisableSandbox: true });
  assert.equal(outside.behavior, "deny");
  assert.match(outside.message, /^The project chat only runs commands in a sandbox.*start_chat/);
  assert.equal((await claudePermission({ tool_name: "Write", input: { file_path: path.join(project, "a") } }, options)).behavior, "deny");
});

test("the project reader works without a shell and rechecks access for every file", async () => {
  const project = tempDir(), folder = tempDir();
  fs.writeFileSync(path.join(project, "guide.txt"), "read here");
  fs.writeFileSync(path.join(project, ".env"), "private");
  const read = (file, there = true) => codexRequest("item/tool/call", { tool: "read_file", arguments: { path: file } }, {
    access: "folder", folder, project, reads: [project], commands: "", there: () => there,
  });
  assert.equal((await read("guide.txt")).contentItems[0].text, "read here");
  for (const file of [".env", "../guide.txt", path.join(project, "guide.txt")]) assert.equal((await read(file)).success, false);
  assert.equal(await read("guide.txt", false), null);
});

test("limited file readers share the protection of credential files without a card", async () => {
  const folder = tempDir(), project = tempDir();
  for (const file of [".env", ".env.local", "auth.json", "service-account-dev.json", "a.key", "id_ed25519", ".npmrc", ".env.example", "guide.txt"]) {
    const open = file === "guide.txt" || file === ".env.example";
    for (const access of ["read", "folder"]) {
      const file_path = path.join(access === "read" ? folder : project, file);
      fs.writeFileSync(file_path, "sample");
      const rights = { access, commands: "", project, reads: [project], folder, there: () => true, hold: () => assert.fail("no card") };
      const data = await codexRequest("item/tool/call", { tool: "read_file", arguments: { path: file } }, rights);
      assert.equal(data.success, open, file);
      const { permissions } = claudeSettings({ ...rights, workspace: folder, tmp: folder });
      assert.ok(permissions.ask?.includes("Read"));
      const read = await claudePermission({ tool_name: "Read", input: { file_path } }, rights);
      assert.equal(read.behavior, open ? "allow" : "deny", file);
    }
  }
  const input = { file_path: path.join(project, "guide.txt") };
  assert.equal((await claudePermission({ tool_name: "Read", input }, { access: "read", folder, there: () => true })).behavior, "deny");
});

test("the limited command reader also leaves credential files alone", posix, () => {
  const folder = tempDir();
  for (const file of ["auth.json", "service-account-dev.json", ".env.example"]) {
    fs.writeFileSync(path.join(folder, file), "sample");
    assert.equal(readsOnly(`/bin/zsh -c 'cat ${file}'`, { folder, cwd: folder }), file === ".env.example");
  }
});
