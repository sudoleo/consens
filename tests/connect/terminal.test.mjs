/** Everything a person decides at the computer, over the terminal and over the window of the desktop app. */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { accessOf } from "../../connect/app.mjs";
import { address, listen, tell } from "../../connect/control.mjs";
import { Desktop } from "../../connect/desktop.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { realFolder } from "../../connect/places.mjs";
import { Terminal, typedPath } from "../../connect/terminal.mjs";
import { decideHere, onlyLess, shownHold } from "../../connect/person.mjs";
import { Browser } from "./browser.mjs";
import { FakeDriver } from "./fake_driver.mjs";
import { FakeServer, computer, newChat, question, tempDir, until } from "./helpers.mjs";

const DEVICE = { id: "0011223344556677", token: `cns_dev_${"a".repeat(43)}`, account: "someone@example.com", key: "c0".repeat(12), name: "Test" };

/** A terminal in which the given answers are typed. */
function typing(paths, answers, more = {}) {
  const shown = [];
  const terminal = new Terminal({
    paths, lang: "de", command: "consens-connect", print: (line) => shown.push(line),
    ask: async (words) => { shown.push(words); return answers.length ? answers.shift() : null; }, ...more,
  });
  return { terminal, answers, text: () => shown.join("\n") };
}

/** A running program that answers on its socket. */
async function program(t) {
  const user = tempDir();
  const home = tempDir();
  const base = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const setup = await computer(t, { home, userHome: user });
  writeJson(base.device, { ...DEVICE, token: setup.app.device.token, base: "https://consens.example" });
  const door = await listen(setup.paths || base, { person: (request) => setup.app.person(request) });
  t.after(() => door.close());
  const project = path.join(user, "Projekte", "mein shop");
  fs.mkdirSync(project, { recursive: true });
  return { ...setup, paths: base, project, user };
}

test("manual access choices and full access identify the account in both languages", async t => {
  const { paths } = await program(t);
  for (const lang of ["de", "en"]) {
    const question = typing(paths, ["1", "n"], { lang });
    assert.equal(await question.terminal.access([]), 1);
    const lines = question.text().split(DEVICE.account);
    assert.equal(lines.length, 3);
    assert.match(lines[1], /Full [Aa]uto/);
    assert.match(lines[2], lang === "de" ? /löschen.*Internet/ : /delete.*internet/);
    assert.doesNotMatch(lines[1], /überall|everywhere/);
  }
});

test("level, folders and devices from a terminal, with and without a running program", async (t) => {
  const { app, paths, project, user } = await program(t);
  const run = async (command, args = [], answers = [], more = {}) => { const at = typing(paths, answers, more); return [await at.terminal[command](args), at.text()]; };
  assert.deepEqual((await run("access", [], [""]))[0], 0);
  assert.equal(app.access.most, "", "Enter changes nothing");
  assert.match((await run("access", [], ["1", "j"]))[1], /Ganzer Computer\.$/);
  assert.equal(app.access.most, "all");
  app.access.load();
  assert.equal(app.access.fullAuto, true);
  assert.equal(await decideHere({ access: app.access }, { do: "grant", level: "own", first: true }), "over");
  assert.equal(app.access.most, "all");
  assert.equal((await run("access", ["everything"]))[0], 2);
  assert.equal((await run("access", [], ["7"]))[0], 2);
  assert.equal(app.access.most, "all");
  assert.equal((await run("access", ["folder"]))[0], 0);

  assert.match((await run("folder", [], [process.platform === "win32" ? `"${project}"` : project.replace(" ", "\\ ")]))[1], /Freigegeben: .*mein shop$/);
  assert.match((await run("folder", ["."], [], { cwd: user }))[1], /zum Schutz deiner Dateien.*Projektordner.*\.claude und \.git/);
  assert.match((await run("folder", [], ["gibt/es/nicht"]))[1], /gibt es nicht/);
  assert.match((await run("folder", [], [""]))[1], /1 {2}.*mein shop[\s\S]*Nichts geändert/);
  assert.equal((await run("folder", ["remove", "5"]))[0], 2);
  assert.equal((await run("folder", ["remove", "1"]))[0], 0);
  assert.deepEqual(app.access.local().folders, []);

  const evil = await Browser.make("iPhone\u202e\u001b[2J\n Code: 0000 0000 " + "x".repeat(100));
  app.access.requestDevice({ action: "POST /access/devices", json: await evil.sign("POST /access/devices", { spki: evil.spki, name: evil.name }) });
  const [{ code }] = app.access.local().waiting;
  const [status, text] = await run("asks", [], ["j"]);
  assert.equal(status, 0);
  assert.ok(text.includes(`Code: ${code}`) && !/[\u001b\u202e]/.test(text));
  assert.equal(app.access.local().devices.length, 1);
  assert.match((await run("asks"))[1], /wartet nichts/);
  assert.match((await run("devices"))[1], /1 {2}iPhone/);
  await run("devices", ["remove", "1"]);
  assert.deepEqual(app.access.local().devices, []);

  // A question the page asked opens here as well, and leaving it is a no.
  app.access.ask("folder");
  await run("asks", [], [""]);
  assert.equal(app.access.asking, "");
});

test("Enter skips a different device and leaves its request pending", async (t) => {
  const { app, paths } = await program(t);
  const phone = await Browser.make("iPhone, consens");
  const browser = await Browser.make("Mac, Chrome");
  for (const device of [phone, browser]) {
    const action = "POST /access/devices";
    app.access.requestDevice({ action, json: await device.sign(action, { spki: device.spki, name: device.name }) });
  }
  const [first, second] = app.access.local().waiting;
  const at = typing(paths, ["", "j"]);
  assert.equal(await at.terminal.asks(), 0);
  assert.ok(at.text().includes(first.code) && at.text().includes(second.code));
  assert.deepEqual(app.access.local().waiting, [first]);
  assert.deepEqual(app.access.local().devices.map(item => item.id), [browser.id]);
});

test("without a running program the file is written here", async () => {
  const home = tempDir();
  const user = tempDir();
  const paths = locate({ CONSENS_HOME: home, CONSENS_FILES: path.join(home, "files") });
  const nobody = typing(paths, []);
  assert.equal(await nobody.terminal.access(["all"]), 1);
  assert.match(nobody.text(), /mit keinem consens-Konto verbunden/);
  writeJson(paths.device, { ...DEVICE, base: "https://consens.example" });
  fs.mkdirSync(path.join(user, "shop"));
  assert.equal(await typing(paths, [], { home: user }).terminal.access(["folder"]), 0);
  assert.equal(await typing(paths, [], { home: user }).terminal.folder([path.join(user, "shop")]), 0);
  const file = path.join(paths.accounts, DEVICE.key, "access.json");
  const { most, folders } = readJson(file);
  assert.deepEqual([most, folders.length], ["folder", 1]);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const asks = typing(paths, []);
  await asks.terminal.asks();
  assert.match(asks.text(), /wartet nichts/);
});

test("an older program that runs is not gone round", async (t) => {
  const paths = locate({ CONSENS_HOME: tempDir() });
  writeJson(paths.device, { ...DEVICE, base: "https://consens.example" });
  const door = await listen(paths, { status: () => ({}) });
  t.after(() => door.close());
  const at = typing(paths, []);
  assert.equal(await at.terminal.access(["all"]), 1);
  assert.match(at.text(), /älter/);
  assert.ok(!fs.existsSync(path.join(paths.accounts, DEVICE.key, "access.json")));
});

test("a command, an address and the AI's question are answered in the terminal", async (t) => {
  const { server, paths } = await program(t);
  const chat = await newChat(server);
  const answer = server.request("POST", "/agent", question(chat, "allow host choose several"));
  // Each question comes when the one before it is answered, now at once and now a moment later.
  const at = typing(paths, ["i", "n", "9", "1, 2"]);
  await until(async () => { await at.terminal.asks(); return !at.answers.length; });
  assert.match(at.text(), /möchte .*diesen Befehl ausführen[\s\S]* {4}git push[\s\S]*Begründung der KI: to publish/);
  assert.match(at.text(), /diese Adresse erreichen: example\.org/);
  assert.match(at.text(), /passt nicht zur Frage/);
  assert.match((await answer.finish()).frames.at(-1).data.response, /allow=\{"action":"continue"\} host=\{"action":"deny"\} choose=\{"action":"choose","picked":\[0,1\]\}/);
});

test("the window: the same questions as one state, and what it answers", async (t) => {
  const line = await FakeServer.open(t);
  const home = tempDir();
  const user = tempDir();
  fs.mkdirSync(path.join(user, "shop"));
  const paths = locate({ CONSENS_HOME: path.join(home, ".consens"), CONSENS_FILES: path.join(home, "consens") });
  writeJson(paths.device, { ...DEVICE, base: line.base });
  const told = [];
  const desktop = new Desktop({
    paths, base: line.base, log: () => {}, send: (text) => told.push(JSON.parse(text)), open: async () => {},
    drivers: { claude: new FakeDriver("claude", { pace: 5 }), chatgpt: new FakeDriver("chatgpt", { pace: 5 }) },
    service: { ours: () => false }, app: { home: user, link: { times: { firstWait: 10, longestWait: 50 } } },
  });
  desktop.lookForClaude = async () => {};
  t.after(() => desktop.stop());
  await desktop.start();
  const shows = (check) => until(() => told.at(-1)?.person && check(told.at(-1)));
  await shows(({ connection }) => connection === "ready");
  const say = (request) => desktop.receive(`person ${JSON.stringify(request)}`);

  assert.deepEqual((await line.ask("POST", "/access/ask", { what: "access" })).json, { asking: "access" }, "no command to type where a window opens");
  await shows(({ person }) => person.question === "access");
  await say({ do: "grant", level: "folder" });
  await shows(({ person, decided }) => person.most === "folder" && person.question === "" && decided.error === "");
  await say({ do: "folder", path: user });
  await shows(({ decided }) => decided.do === "folder" && decided.error === "blocked");
  await say({ do: "folder", path: path.join(user, "shop") });
  await shows(({ person }) => person.folders[0]?.path === realFolder(path.join(user, "shop")));

  const browser = await Browser.make();
  await browser.send(line, "POST /access/devices", { spki: browser.spki, name: browser.name });
  await shows(({ person }) => person.waiting[0]?.id === browser.id);
  await say({ do: "approve", id: browser.id });
  await shows(({ person }) => person.devices[0]?.name === browser.name && !person.waiting.length);

  const answer = line.request("POST", "/agent", question(await newChat(line), "allow"));
  await shows(({ person, running }) => person.holds[0]?.hold.access.command === "git push" && running[0].waiting);
  const { chat, request, hold } = told.at(-1).person.holds[0];
  await say({ do: "decide", chat, request, id: hold.id, action: "continue" });
  assert.match((await answer.finish()).frames.at(-1).data.response, /"action":"continue"/);
  await shows(({ person }) => !person.holds.length);

  // Another program of this user has only the socket: it sees, takes away and says no.
  const at = (answers, ...rest) => { const one = typing(paths, answers, { home: user }); return [one, () => one.terminal[rest[0]](rest.slice(1))]; };
  const type = async (answers, ...rest) => { const [one, go] = at(answers, ...rest); await go(); return one.text(); };
  const other = await Browser.make("Other");
  await other.send(line, "POST /access/devices", { spki: other.spki, name: other.name });
  const second = line.request("POST", "/agent", question(await newChat(line), "allow"));
  await shows(({ person }) => person.holds.length && person.waiting.length);
  const { person: [open, waits] } = { person: [told.at(-1).person.holds[0], told.at(-1).person.waiting[0]] };
  const over = (request) => tell(paths, `person ${JSON.stringify(request)}`);
  const before = JSON.stringify(desktop.app.access.state);
  const decide = { do: "decide", chat: open.chat, request: open.request, id: open.hold.id };
  for (const request of [{ do: "grant", level: "all" }, { do: "grant", level: "folder" }, { do: "folder", path: user }, { do: "approve", id: waits.id }, { do: "begin" }, { ...decide, action: "continue" }, { ...decide, action: "always" }, { ...decide, action: "steer", text: "x" }, { ...decide, action: "choose", choice: 0 }, decide]) {
    assert.equal((await over(request)).error, "window", JSON.stringify(request));
  }
  assert.equal(JSON.stringify(desktop.app.access.state), before);
  assert.match(await type([], "access", "all"), /Öffne dafür die consens-App/);
  assert.match(await type(["j", "j"], "asks"), /Ja sagst du in der consens-App[\s\S]*Öffne dafür/);
  assert.equal(desktop.app.access.asked().length, 1);
  await type(["n", "n"], "asks");
  assert.match((await second.finish()).frames.at(-1).data.response, /"action":"deny"/);
  assert.equal(desktop.app.access.asked().length, 0);
  assert.equal((await over({ do: "grant", level: "own" })).most, "own", "less goes from everywhere");
  await say({ do: "grant", level: "folder" });

  // Commands without a question: the terminal asks, the window answers.
  const wish = (ids) => over({ do: "ask", what: "commands", ids });
  assert.equal((await wish(["other"])).error, "invalid");
  assert.equal((await wish(["chatgpt"])).error, "");
  await shows(({ person }) => person.question === "commands" && person.commands.join() === "chatgpt");
  assert.equal((await line.ask("GET", "/access")).json.asking, "", "none of the page's");
  assert.equal((await over({ do: "commands" })).error, "window");
  await say({ do: "decline" });
  await shows(({ person }) => person.question === "" && !person.commands.length);
  assert.equal(readJson(paths.settings)?.commands, undefined);
  assert.equal((await say({ do: "commands", ids: ["chatgpt"] })).error, "over");
  await wish(["claude", "chatgpt"]);
  // The yes is for those the window showed. Another question by now, or a window that names nobody, sets nothing.
  for (const [ids, error] of [[undefined, "invalid"], [[], "invalid"], [["chatgpt"], "over"], [["claude", "claude"], "over"], [["claude", "chatgpt", "other"], "over"]]) assert.equal((await say({ do: "commands", ids })).error, error, String(ids));
  assert.equal(readJson(paths.settings)?.commands, undefined);
  await say({ do: "commands", ids: ["chatgpt", "claude"] });
  await shows(({ person, decided }) => person.question === "" && decided.do === "commands" && decided.error === "");
  assert.deepEqual(readJson(paths.settings).commands, { claude: true, chatgpt: true });

  // While it pauses, access can still be taken away.
  await desktop.receive("pause");
  await until(() => told.at(-1).connection === "paused");
  assert.equal((await say({ do: "grant", level: "own" })).most, "own");
  await desktop.receive("resume");
  await shows(({ person }) => person.most === "own");
});

test("what a crashed app leaves behind locks nobody out, and one that hangs is not gone round", { skip: process.platform === "win32" }, async (t) => {
  const paths = locate({ CONSENS_HOME: tempDir() });
  writeJson(paths.device, { ...DEVICE, base: "https://consens.example" });
  const crashed = spawnSync(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", address(paths)]);
  assert.equal(crashed.signal, "SIGKILL");
  assert.ok(fs.existsSync(address(paths)));
  assert.equal(await typing(paths, []).terminal.access(["folder"]), 0);
  const { most } = accessOf(paths, readDevice(paths));
  assert.equal(most, "folder");

  // Takes the connection and says nothing.
  fs.rmSync(address(paths));
  const silent = net.createServer((socket) => socket.on("data", () => socket.destroy()));
  await new Promise((resolve) => { silent.listen(address(paths), resolve); });
  t.after(() => silent.close());
  const at = typing(paths, []);
  assert.equal(await at.terminal.access(["all"]), 1);
  assert.match(at.text(), /antwortet gerade nicht/);
  assert.equal(accessOf(paths, readDevice(paths)).most, "folder");
  assert.equal(await listen(paths, {}), null, "nor does a second program take its place");
  assert.ok(silent.listening && fs.existsSync(address(paths)));
});

test("less is showing, taking away, a no and a lower level", () => {
  for (const request of [{ do: "show" }, { do: "forget", id: "x" }, { do: "decide", action: "deny" }, { do: "grant", level: "own" }]) assert.equal(onlyLess(request, "folder"), true);
  for (const request of [null, {}, { do: "grant", level: "folder" }, { do: "grant", level: "root" }, { do: "approve" }]) assert.equal(onlyLess(request, "folder"), false);
  assert.equal(onlyLess({ do: "grant", level: "own" }, ""), false);
});

test("nothing but the known decisions, and a full disk grants nothing", async () => {
  const dir = tempDir();
  const paths = locate({ CONSENS_HOME: dir });
  const access = accessOf(paths, { ...DEVICE, dir: path.join(dir, "accounts", "a") }, { home: tempDir() });
  for (const request of [null, 5, {}, { do: "constructor" }, { do: "begin", level: "all" }, { do: "grant", level: "root" }, { do: "grant" }]) assert.equal(await decideHere({ access }, request), "invalid");
  for (const request of [{ do: "approve" }, { do: "decline", id: "x" }, { do: "remove", id: {} }, { do: "decide", id: "x" }]) assert.equal(await decideHere({ access }, request), "over");
  assert.equal(await decideHere({ access }, { do: "folder" }), "missing");
  for (const confirmed of [undefined, null, 1, "true", false]) {
    assert.equal(await decideHere({ access }, { do: "grant", level: "all", confirmed }), "invalid");
  }
  assert.equal(await decideHere({ access }, { do: "grant", level: "all", confirmed: true, device: "previous" }), "over");
  const choice = { do: "grant", level: "all", confirmed: true, device: access.device };
  assert.equal(await decideHere({ access }, choice), "invalid");
  assert.equal(access.most, "");
  access.save = () => { throw Object.assign(new Error("x"), { code: "ENOSPC" }); };
  assert.equal(await decideHere({ access }, { ...choice, consent: 2 }), "disk_full");
  assert.equal(access.most, "");
});

test("a path as people type it or drag it in", { skip: process.platform === "win32" }, () => {
  const at = { cwd: "/w", home: "/Users/x" };
  assert.deepEqual(["/a\\ b/c ", "'/a b'", '"/a b"', "~/shop", "~", "sub", "..", "", "  "].map((given) => typedPath(given, at)), ["/a b/c", "/a b", "/a b", "/Users/x/shop", "/Users/x", "/w/sub", "/", "", ""]);
  assert.equal(typedPath("C:\\Users\\x", { ...at, platform: "win32" }).includes("C:\\Users\\x"), true);
});

test("the terminal requires the running program to confirm Full Auto", async t => {
  const { paths } = await program(t);
  const { terminal, text } = typing(paths, ["j"]);
  terminal.tell = async () => ({ most: "all", full_auto: false, folders: [] });
  assert.equal(await terminal.access(["all"]), 1);
  assert.doesNotMatch(text(), /So weit dürfen/);
});

test("local full access only succeeds for the terms shown on this computer", async t => {
  const { app: { access } } = await computer(t);
  const grant = { do: "grant", level: "all", confirmed: true, device: access.device };
  assert.equal(await decideHere({ access }, grant), "invalid");
  assert.equal(access.most, "");
  assert.equal(await decideHere({ access }, { ...grant, consent: 2 }), "");
  access.load();
  assert.equal(access.fullAuto, true);
});

test("the folder default requires a confirmed decision on this connection", async (t) => {
  const { app: { access } } = await computer(t);
  const request = { do: "grant", device: access.device, level: "folder", folder_auto: true, confirmed: true, consent: 2 };
  assert.equal(onlyLess(request, "all"), false);
  assert.equal(await decideHere({ access }, request), "invalid");
  access.begin("folder", null);
  for (const change of [{ device: "" }, { confirmed: false }, { confirmed: "true" }, { folder_auto: "true" }]) {
    assert.equal(await decideHere({ access }, { ...request, ...change }), "invalid");
    assert.equal(access.fullAuto, false);
  }
  assert.equal(await decideHere({ access }, request), "");
  access.load();
  assert.equal(access.fullAuto, true);
  assert.equal(await decideHere({ access }, { ...request, folder_auto: false, confirmed: false }), "");
  assert.equal(access.fullAuto, false);
});

for (const lang of ["de", "en"]) test("a merge names the actual branch and never offers to remember it in the terminal " + lang, async () => {
  for (const [choice, action] of [["1", "continue"], ["2", "deny"]]) {
    const { terminal, text } = typing({}, ["", choice], { lang });
    const decisions = [];
    const hold = shownHold({ id: "merge", kind: "access", access: { kind: "command", once: true, target: "develop", command: "git merge topic" } });
    terminal.tell = async request => {
      if (request.do !== "show") { decisions.push(request.action); return {}; }
      return { waiting: [], holds: [{ chat: "chat", provider: "claude", hold }] };
    };
    assert.equal(await terminal.asks(), 0);
    assert.match(text(), lang === "de" ? /Nach develop übernehmen.*\n.*Abbrechen/ : /Merge into develop.*\n.*Cancel/);
    assert.doesNotMatch(text(), /immer|always/i);
    assert.deepEqual(decisions, [action]);
  }
});

for (const lang of ["de", "en"]) test("a setup choice names its project in the terminal " + lang, async () => {
  for (const [choice, action] of [["1", "continue"], ["2", "always"], ["3", "deny"]]) {
    const { terminal, text } = typing({}, [choice], { lang });
    const decisions = [];
    terminal.tell = async request => {
      if (request.do !== "show") { decisions.push(request.action); return {}; }
      return { waiting: [], holds: [{ chat: "chat", provider: "claude", hold: shownHold({ id: "setup", kind: "access", access: { kind: "command", setup: true, command: "example" } }, "Laden 42") }] };
    };
    assert.equal(await terminal.asks(), 0);
    assert.match(text(), /Laden 42/);
    for (const label of lang === "de" ? ["Einmal ausführen", "In diesem Projekt immer ausführen", "Ohne diesen Befehl fortfahren", "mit deinen Rechten"] : ["Run once", "Always run it in this project", "Continue without this command", "your permissions"]) assert.ok(text().includes(label), text());
    assert.deepEqual(decisions, [action]);
  }
});
