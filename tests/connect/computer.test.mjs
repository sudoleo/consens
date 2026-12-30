/** The computer as the AI sees and uses it (connect/computer.mjs, computer_tool.mjs). The system's part is a stand-in here; computer.real.mjs has the real one. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Computer } from "../../connect/computer.mjs";
import { ComputerLeave } from "../../connect/computer_leave.mjs";
import { ComputerTools } from "../../connect/computer_tool.mjs";
import { Holds } from "../../connect/holds.mjs";
import { granted, sleep, tempDir, until } from "./helpers.mjs";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake_computer.mjs");
const FAST = { calm: 100, patience: 200, allows: 300, looks: 30, opens: 700, rests: 1, keeps: 60_000 };
const part = (name, more = {}) => ({ role: "Button", name, value: "", hint: "", depth: 0, x: 200, y: 100, w: 40, h: 20, off: false, on: false, picked: false, open: false, secret: false, site: "", ...more });
const window = (id, app, more = {}) => ({ id, pid: id * 10, app, title: `${app} title`, x: 100, y: 50, w: 800, h: 600, front: false, small: false, ...more });
const CALM = {
  state: { control: true, screen: true, locked: false, away: false }, still: 60_000, screens: [{ number: 1, x: 0, y: 0, w: 1440, h: 900 }],
  windows: [window(1, "Notes", { front: true }), window(2, "Mail")], parts: [part("Save"), part("Secret", { role: "TextField", secret: true })],
};

function desk(t, { platform = "darwin", times = {}, ...world } = {}) {
  const dir = tempDir(t);
  const [file, heard] = [path.join(dir, "world"), path.join(dir, "heard")];
  let now = { ...CALM, ...world };
  // In one move: the stand-in reads it at any moment.
  const set = (more) => { now = { ...now, ...more }; fs.writeFileSync(`${file}.new`, JSON.stringify(now)); fs.renameSync(`${file}.new`, file); };
  set({});
  fs.writeFileSync(heard, "");
  const opened = [];
  const computer = new Computer({ dir, platform, command: [process.execPath, FAKE, file, heard], times, run: async (program, args) => {
    if (program.endsWith("mdfind")) return { code: 0, stdout: now.apps || "", stderr: "" };
    opened.push(args);
    return now.unknown === args[1] ? { code: 1, stdout: "", stderr: `Unable to find application named '${args[1]}'` } : { code: 0, stdout: "", stderr: "" };
  } });
  t.after(() => computer.quit("SIGKILL"));
  const all = () => fs.readFileSync(heard, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { computer, set, opened, all, did: () => all().filter(([what]) => !["begin", "state", "windows", "parts", "picture", "pointer"].includes(what)) };
}

const leave = (on) => ({ on, set(next) { this.on = next; } });
function answer(place, { chat = "c1", way = "free", leaves = false, choice = leave(true), says = () => ({ action: "continue" }), ...options } = {}) {
  const [events, asked, files] = [[], [], []];
  const entry = { chat };
  const run = { entry, chat, turn: { id: "t1" }, over: false, stopping: "", writer: { handle: (event) => events.push(event) }, holds: { ask: async (request) => { asked.push(request.computer ? "computer" : request.command); return says(request); } } };
  const runs = { running: new Map([[chat, run]]), underWay() {}, may: () => true, log() {}, store: { saveFile: (_chat, file) => files.push(file), dropFile() {} } };
  const tools = new ComputerTools(runs, place.computer, { way: () => way, leaves: () => leaves }, { times: FAST, lang: "en", listed: "consens", leave: choice, ...options });
  const call = async (name, input = {}, gone = new AbortController().signal) => {
    const { parts, failed } = await tools.call(entry, name, input, gone);
    return { text: parts[0], failed, picture: parts.find((one) => one.type === "image") };
  };
  return { tools, run, entry, events, asked, files, look: (input) => call("look_at_computer", input), use: (...steps) => call("use_computer", { steps }), call };
}

test("it sees the windows, and of the front one a picture and what stands in it", async (t) => {
  const { look, files, events } = answer(desk(t));
  const { text, failed, picture } = await look();
  assert.equal(failed, false);
  assert.match(text, /- \[w1\] Notes "Notes title" \(in front\)\n- \[w2\] Mail/);
  assert.match(text, /This is \[w1\] Notes.*\n\nPicture: 400×300\./);
  // The middle of the element, from places of the desktop to those of the picture.
  assert.match(text, /- Button "Save" \[e1\] at 60,30\n- TextField "Secret" \[e2\] \(password\)/);
  assert.equal(picture.data, "UElD");
  assert.deepEqual([files.length, files[0].origin.source, events.at(-1).name, events.at(-1).state], [1, "computer", "operate", "succeeded"]);
  assert.ok(text.includes(`picture:${files[0].id.slice(0, 12)}`));
});

test("steps go to the window it works with, by mark and by place, and end at the first that fails", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  await look({ window: "mail" });
  assert.match((await use({ do: "click", ref: "e1" }, { do: "click", x: 200, y: 150, button: "right" }, { do: "key", key: "Command+s" })).text, /^All 3 steps done\./);
  const [[, first], [, second], [, third]] = place.did();
  assert.deepEqual([first.window, first.part], [2, 0]);
  assert.deepEqual([second.x, second.y, second.button], [500, 350, "right"]);
  assert.deepEqual([third.keys, third.window], ["Command+s", 2]);
  place.set({ errors: { click: ["covered", "Dock"] } });
  assert.match((await use({ do: "click", ref: "e1" }, { do: "key", key: "Enter" })).text, /^0 of 2 steps done\. Step 1 \(click\) did not work: Dock lies over this place\./);
  assert.equal(place.did().length, 4);
});

test("a place counts only for the window of the picture and as long as it stands there", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  assert.match((await use({ do: "click", x: 5, y: 5 })).text, /there is no picture yet/);
  await look();
  assert.match((await use({ do: "click", x: 500, y: 5 })).text, /not in the picture/);
  assert.match((await use({ do: "window", window: "w2" }, { do: "click", x: 5, y: 5 })).text, /1 of 2 steps done.*shows another window/);
  await look({ window: "Notes" });
  place.set({ windows: [window(1, "Notes", { front: true, x: 300 })] });
  assert.match((await use({ do: "click", x: 5, y: 5 })).text, /the window was moved/);
  assert.deepEqual(place.did(), []);
});

test("while the person works in another window, what has a mark goes on behind it, without mouse and keyboard", async (t) => {
  const place = desk(t, { still: 0, windows: [window(1, "Notes", { front: true }), window(2, "Mail")] });
  const { look, use, run } = answer(place);
  await look({ window: "mail" });
  const { text } = await use({ do: "type", ref: "e1", text: "Ada", replace: true }, { do: "click", ref: "e1" }, { do: "scroll", ref: "e1" });
  assert.match(text, /^All 3 steps done\.[^]*This is \[w2\] Mail/);
  assert.deepEqual(place.did().map(([what, { window: id, quiet }]) => [what, id, quiet]), [["type", 2, true], ["click", 2, true], ["scroll", 2, true]]);
  // Their next window is theirs, also one of the same program. Only a new one of that program behind it can be what a step opened.
  place.set({ windows: [window(5, "Mail", { pid: 20, front: true }), window(1, "Notes"), window(2, "Mail")] });
  await look();
  place.set({ windows: [window(1, "Notes", { front: true }), window(5, "Mail", { pid: 20 }), window(2, "Mail")] });
  await use({ do: "click", ref: "e1" });
  assert.equal(run.computer.target, 2);
  place.set({ then: { click: { windows: [window(5, "Mail", { pid: 20, front: true }), window(6, "Mail", { pid: 20, title: "Panel" }), window(2, "Mail")] } } });
  assert.match((await use({ do: "click", ref: "e1" })).text, /This is \[w4\] Mail "Panel"/);
});

test("what needs mouse or keyboard waits for the person, and gives back what they had in front", async (t) => {
  const place = desk(t, { still: 0, loud: true, windows: [window(1, "Notes", { front: true }), window(2, "Mail")] });
  const { look, use } = answer(place);
  await look({ window: "mail" });
  assert.match((await use({ do: "type", ref: "e1", text: "Ada" })).text, /^0 of 1 steps done.*the person is using mouse and keyboard/);
  assert.deepEqual(place.did().map(([, { quiet }]) => quiet), [true]);
  // They rest, but were at work a moment ago.
  place.set({ still: 5000, menu: true });
  await use({ do: "type", ref: "e1", text: "Ada" }, { do: "key", key: "Enter" });
  const back = { window: 2, top: 1, x: 7, y: 8 };
  assert.deepEqual(place.did().slice(1).map(([what, more]) => [what, more.quiet ?? null]), [["type", true], ["type", false], ["key", null], ["back", null]]);
  // An open menu would have closed: once more after the next steps, and then no more.
  place.set({ menu: false });
  await use({ do: "wait", seconds: 0 });
  await use({ do: "wait", seconds: 0 });
  assert.deepEqual(place.did().slice(5).map(([what, more]) => [what, more]), [["back", back]]);
  // Nobody has been here for a while: the window stays where one can see it.
  place.set({ still: 600_000 });
  await use({ do: "key", key: "Enter" });
  assert.equal(place.did().at(-1)[0], "key");
});

test("on Windows every step waits for the person and goes with the mouse", async (t) => {
  const place = desk(t, { platform: "win32" });
  const { look, use } = answer(place);
  await look();
  await use({ do: "type", ref: "e1", text: "Ada" }, { do: "window", window: "w2" });
  assert.deepEqual(place.did().map(([what, more]) => [what, more.part ?? null, more.quiet ?? null]), [["click", 0, null], ["type", null, null], ["bring", null, null]]);
  place.set({ still: 0 });
  assert.match((await use({ do: "key", key: "Enter" })).text, /the person is using mouse and keyboard/);
});

test("the person at the mouse comes first, and a window of theirs does not become the target", async (t) => {
  const place = desk(t);
  const { look, use, run } = answer(place);
  await look();
  place.set({ still: 0, windows: [window(3, "Chat", { front: true }), window(1, "Notes")] });
  const { text } = await use({ do: "click", ref: "e1", count: 2 });
  assert.match(text, /^0 of 1 steps done.*the person is using mouse and keyboard/);
  assert.match(text, /This is \[w1\] Notes/);
  assert.equal(run.computer.target, 1);
  assert.deepEqual(place.did(), []);
  // Once they rest, a window that its own step opened is the next it works with.
  place.set({ still: 60_000, windows: [window(4, "Notes", { pid: 10, title: "Panel", front: true }), window(1, "Notes")] });
  assert.match((await use({ do: "key", key: "Enter" })).text, /This is \[w4\] Notes "Panel"/);
});

test("no password is typed and no question of the system answered", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  await look();
  assert.match((await use({ do: "type", ref: "e2", text: "x" })).text, /password field/);
  assert.deepEqual(place.did(), []);
  place.set({ errors: { parts: ["persons", "macOS"] } });
  const { text, picture } = await look();
  assert.match(text, /a question or a page that only the person answers/);
  assert.equal(picture, undefined);
});

test("one chat has the mouse at a time, until its answer is over", async (t) => {
  const place = desk(t);
  const [one, two] = [answer(place), answer(place, { chat: "c2" })];
  await one.look();
  const { text, failed } = await two.look();
  assert.ok(failed);
  assert.match(text, /Another chat is using mouse and keyboard/);
  assert.equal(two.events.at(-1).reason, "taken");
  one.tools.end(one.run);
  assert.equal((await two.look()).failed, false);
});

test("only a chat with the whole computer is not asked, the others once in an answer", async (t) => {
  const place = desk(t);
  assert.deepEqual(answer(place, { way: "" }).tools.tools({}), []);
  assert.deepEqual(answer(place, { way: "locked" }).tools.tools({}), []);
  assert.deepEqual(answer(desk(t, { platform: "linux" })).tools.tools({}), []);
  const asks = answer(place, { way: "locked", leaves: true });
  await asks.look();
  await asks.look();
  assert.equal(asks.asked.length, 1);
  asks.tools.end(asks.run);
  const denied = answer(place, { way: "asks", says: () => ({ action: "deny" }) });
  const before = place.all().length;
  assert.match((await denied.look()).text, /the person did not allow it/);
  assert.equal(place.all().length, before);
});

test("menus are a step on a Mac alone", (t) => {
  const steps = (platform) => { const { tools } = answer(desk(t, { platform })); return tools.tools({})[1]; };
  assert.match(steps("darwin").description, /- menu:.*[\s\S]*Command\+c|Command\+c[\s\S]*- menu:/);
  assert.doesNotMatch(steps("win32").description, /- menu:|Command/);
});

test("it waits while the person allows it, and says where when they do not", async (t) => {
  const place = desk(t, { state: { ...CALM.state, control: false } });
  const { look, events } = answer(place);
  const { text, failed } = await look();
  assert.ok(failed);
  assert.match(text, /System Settings > Privacy & Security > "Device Control and Data Access".*lists this program as "consens"/);
  assert.equal(events.at(-1).reason, "not_allowed");
  const again = look();
  await sleep(60);
  place.set({ state: CALM.state });
  assert.equal((await again).failed, false);
});

test("without leave to see the screen there is text, and a new leave counts at once", async (t) => {
  const place = desk(t, { state: { ...CALM.state, screen: false } });
  const { look } = answer(place);
  const blind = await look();
  assert.match(blind.text, /there is no picture[\s\S]*"Save" \[e1\]/);
  assert.equal(blind.picture, undefined);
  place.set({ state: CALM.state });
  assert.ok((await look()).picture);
  assert.equal(place.all().filter(([what]) => what === "begin").length, 2);
});

test("without leave to see the screen its marks can be used, and the picture is there once it is allowed", async (t) => {
  const place = desk(t, { state: { ...CALM.state, screen: false } });
  const { look, use } = answer(place);
  await look();
  assert.match((await use({ do: "click", ref: "e1" })).text, /^Done\./);
  assert.equal(place.did().at(-1)[2], "Save");
  place.set({ state: CALM.state });
  assert.ok((await use({ do: "click", ref: "e1" })).picture);
});

test("marks never reach what another chat looked at since", async (t) => {
  const place = desk(t);
  const [one, two] = [answer(place), answer(place, { chat: "c2" })];
  await one.look({ window: "Mail" });
  place.computer.holder.last = 0;
  place.set({ parts: [part("Delete everything")] });
  await two.look({ window: "Notes" });
  two.run.over = true;
  const { text } = await one.use({ do: "click", ref: "e1" });
  assert.match(text, /0 of 1 steps done.*Look again/);
  assert.deepEqual(place.did(), []);
  assert.match((await one.use({ do: "click", ref: "e1" })).text, /^Done\./);
});

test("marks of a part of the system that has ended since are said to be old", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  await look();
  place.computer.quit();
  assert.match((await use({ do: "click", ref: "e1" })).text, /0 of 1 steps done.*Look again/);
});

test("nothing is dropped at a place of a picture once the window has moved", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  await look();
  place.set({ windows: [window(1, "Notes", { front: true, x: 400 }), window(2, "Mail")] });
  assert.match((await use({ do: "drag", ref: "e1", to_x: 100, to_y: 100 })).text, /moved since the picture/);
  assert.deepEqual(place.did(), []);
});

test("an answer stopped while the part of the system starts leaves none of it running", async (t) => {
  const place = desk(t, { times: { idle: 50 } });
  const gone = new AbortController();
  const asked = place.computer.ask("state", {}, gone.signal);
  gone.abort();
  await assert.rejects(asked);
  await until(() => !place.computer.hands);
});

test("a locked screen and nobody at it are said as they are", async (t) => {
  const place = desk(t, { state: { ...CALM.state, locked: true } });
  const { look, events } = answer(place);
  assert.match((await look()).text, /screen is locked/);
  assert.equal(events.at(-1).reason, "locked");
  place.set({ state: { ...CALM.state, away: true } });
  assert.match((await look()).text, /Nobody is signed in/);
});

test("a stopped answer stops the mouse, and the next one lets go of the button first", async (t) => {
  const place = desk(t, { silent: "drag" });
  const { look, call, use } = answer(place);
  await look();
  const gone = new AbortController();
  const drags = call("use_computer", { steps: [{ do: "drag", ref: "e1", to: "e2" }] }, gone.signal);
  await until(() => place.did().some(([what]) => what === "drag"));
  gone.abort();
  assert.match((await drags).text, /cut off/);
  await use({ do: "key", key: "Enter" });
  assert.deepEqual(place.did().map(([what]) => what), ["drag", "up", "key"]);
});

test("a part of the system that hangs or ends is said and begins anew", async (t) => {
  const place = desk(t, { silent: "parts", times: { answers: 1000 } });
  const { look } = answer(place);
  assert.match((await look()).text, /did not answer in time/);
  place.set({ silent: "", dies: "picture" });
  assert.match((await look()).text, /ended/);
  place.set({ dies: "" });
  assert.equal((await look()).failed, false);
});

test("a program and an address are opened, a path and an option are not", async (t) => {
  const place = desk(t);
  const { look, use } = answer(place);
  await look();
  assert.match((await use({ do: "open", app: "Mail" })).text, /no window of "Mail" came up|Done/);
  place.set({ windows: [window(7, "Browser", { front: true })] });
  assert.match((await use({ do: "open", address: "https://example.org/" })).text, /This is \[w3\] Browser/);
  for (const step of [{ app: "/bin/sh" }, { app: "-n" }, { address: "file:///etc/passwd" }, {}]) assert.match((await use({ do: "open", ...step })).text, /0 of 1 steps done/);
  assert.deepEqual(place.opened, [["-a", "Mail"], ["https://example.org/"]]);
  // Behind what the person was at a moment ago.
  place.set({ still: 5000, windows: [window(1, "Notes", { front: true }), window(8, "Calendar")] });
  assert.match((await use({ do: "open", app: "Calendar" })).text, /This is \[w4\] Calendar/);
  assert.deepEqual(place.opened.at(-1), ["-g", "-a", "Calendar"]);
});

test("an app is found by the name the Mac shows for it and by that of its file", async (t) => {
  const settings = window(3, "System\u00adeinstellungen", { front: true, file: "System Settings" });
  const shown = "   kMDItemDisplayName = System\u00adeinstellungen\n";
  const place = desk(t, { unknown: "Systemeinstellungen", windows: [settings, window(1, "Notes")], apps: `/Volumes/Backup/Applications/System Settings.app${shown}/System/Applications/System Settings.app${shown}` });
  const { look, use } = answer(place);
  assert.match((await use({ do: "open", app: "Systemeinstellungen" })).text, /^Done\./);
  assert.deepEqual(place.opened, [["-a", "Systemeinstellungen"], ["/System/Applications/System Settings.app"]]);
  // It is in front already, so nothing on the screen changes.
  assert.match((await use({ do: "open", app: "System Settings" })).text, /^Done\./);
  for (const name of ["system settings", "Systemeinstellungen"]) assert.match((await look({ window: name })).text, /This is \[w1\]/);
  place.set({ unknown: "Nothing" });
  assert.match((await use({ do: "open", app: "Nothing" })).text, /there is no app Nothing on this computer/);
});

test("under the name of an old installation it says that consens moves, and asks for nothing that would not last", async (t) => {
  const ownName = { want: () => true };
  const place = desk(t);
  const { look } = answer(place, { ownName, listed: "node" });
  assert.match((await look()).text, /^macOS still lists consens as "node"/);
  assert.doesNotMatch((await look()).text, /"node"/);
  const closed = desk(t, { state: { ...CALM.state, control: false } });
  const { text, failed } = await answer(closed, { ownName, listed: "node" }).look();
  assert.ok(failed);
  assert.match(text, /end it now/);
  assert.ok(closed.all().every(([, more]) => !more.ask));
});

test("nobody has allowed it at first: the first chat asks, whatever it may do, and the choice counts for all", async (t) => {
  const place = desk(t);
  const choice = leave(null);
  const late = answer(place, { choice, says: () => ({ action: "timeout" }) });
  assert.match((await late.look()).text, /did not answer whether the AI may use this computer/);
  assert.deepEqual([choice.on, late.asked, place.all().length], [null, ["computer"], 0]);
  const one = answer(place, { choice, way: "locked", leaves: true });
  assert.match(one.tools.tools({})[0].description, /has not decided yet/);
  await one.look();
  await one.look();
  // The yes to the first question is one for this answer as well.
  assert.deepEqual([choice.on, one.asked], [true, ["computer"]]);
  one.tools.end(one.run);
  const two = answer(place, { choice, chat: "c2" });
  assert.equal((await two.look()).failed, false);
  assert.deepEqual(two.asked, []);
});

test("a no counts as well, and the switch turned off stops at the next step", async (t) => {
  const place = desk(t);
  const choice = leave(null);
  const no = answer(place, { choice, says: () => ({ action: "deny" }) });
  assert.match((await no.look()).text, /has not allowed the AI to use this computer/);
  assert.match((await no.look()).text, /Do not look for another way/);
  assert.deepEqual([choice.on, no.asked, no.events.at(-1).reason, place.all().length], [false, ["computer"], "off", 0]);
  no.tools.allow(true);
  await no.look();
  const uses = no.use({ do: "key", key: "Enter" }, { do: "wait", seconds: 0.2 }, { do: "key", key: "Tab" });
  await until(() => place.did().length === 1);
  no.tools.allow(false);
  const { text, picture } = await uses;
  assert.match(text, /^The person has not allowed/);
  assert.deepEqual([picture, place.did().length, no.tools.computer.hands], [undefined, 1, null], "nothing is looked at any more either");
  assert.deepEqual([no.tools.shown(), answer(desk(t, { platform: "linux" })).tools.shown()], [{ on: false }, null]);
});

test("what cannot be written down is no yes", async (t) => {
  const place = desk(t);
  const { look } = answer(place, { choice: { on: null, set() { throw Object.assign(new Error("full"), { code: "ENOSPC" }); } } });
  assert.match((await look()).text, /could not write down/);
  assert.equal(place.all().length, 0);
});

test("an old installation moves only once the computer may be used", async (t) => {
  const wanted = [];
  const { look } = answer(desk(t), { choice: leave(false), ownName: { want: () => wanted.push(1) } });
  await look();
  assert.deepEqual(wanted, []);
});

test("Full auto and what a chat was allowed before never answer it, and a reviewer never gets it", async () => {
  const shown = [];
  const holds = (more) => new Holds({ show: (hold) => hold && shown.push(hold), free: () => true, offers: () => true, ...more });
  const one = holds();
  const waits = one.ask({ computer: true });
  one.settle();
  assert.deepEqual([shown[0].access, shown[0].auto, shown[0].proof], [{ kind: "computer" }, undefined, true]);
  assert.equal(one.decide(shown[0].id, { action: "always" }), "invalid");
  assert.equal(one.decide(shown[0].id, { action: "continue" }), "");
  assert.deepEqual(await waits, { action: "continue" });
  assert.deepEqual(await holds({ readOnly: true }).ask({ computer: true }), { action: "deny" });
});

test("the switch comes over the line, on only from an approved browser, and is kept", async (t) => {
  const setup = await granted(t, { hosts: { computer: { platform: "darwin" } } });
  const { app, server, browser } = setup;
  const shown = async () => (await server.ask("GET", "/access")).json.computer;
  assert.deepEqual(await shown(), { on: false });
  assert.equal((await server.ask("POST", "/computer", { on: true })).status, 403);
  assert.equal((await browser.send(server, "POST /computer", { on: true })).status, 200);
  assert.deepEqual(await shown(), { on: true });
  assert.equal(new ComputerLeave({ file: app.runs.computer.choice.file }).on, true);
  assert.equal((await server.ask("POST", "/computer", { on: false })).status, 200);
  assert.equal((await server.ask("POST", "/computer", { on: "yes" })).status, 422);
  assert.deepEqual(await shown(), { on: false });
  const linux = await granted(t, { hosts: { computer: { platform: "linux" } } });
  assert.equal((await linux.server.ask("POST", "/computer", { on: true })).status, 403);
  assert.equal((await linux.browser.send(linux.server, "POST /computer", { on: true })).status, 422);
});
