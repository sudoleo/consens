/** The computer as the AI sees and uses it (connect/computer.mjs, computer_tool.mjs). The system's part is a stand-in here; computer.real.mjs has the real one. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Computer } from "../../connect/computer.mjs";
import { ComputerTools } from "../../connect/computer_tool.mjs";
import { sleep, tempDir, until } from "./helpers.mjs";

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
  const computer = new Computer({ dir, platform, command: [process.execPath, FAKE, file, heard], times, run: async (_program, args) => { opened.push(args); return { code: 0, stdout: "", stderr: "" }; } });
  t.after(() => computer.quit("SIGKILL"));
  const all = () => fs.readFileSync(heard, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { computer, set, opened, all, did: () => all().filter(([what]) => !["begin", "state", "windows", "parts", "picture", "pointer"].includes(what)) };
}

function answer(place, { chat = "c1", way = "free", leaves = false, says = () => ({ action: "continue" }), ...options } = {}) {
  const [events, asked, files] = [[], [], []];
  const entry = { chat };
  const run = { entry, chat, turn: { id: "t1" }, over: false, stopping: "", writer: { handle: (event) => events.push(event) }, holds: { ask: async (request) => { asked.push(request.command); return says(request); } } };
  const runs = { running: new Map([[chat, run]]), underWay() {}, may: () => true, log() {}, store: { saveFile: (_chat, file) => files.push(file), dropFile() {} } };
  const tools = new ComputerTools(runs, place.computer, { way: () => way, leaves: () => leaves }, { times: FAST, lang: "en", listed: "consens", ...options });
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
  assert.deepEqual(place.did().map(([what]) => what), ["bring"]);
});

test("the person at the mouse comes first, and a window of theirs does not become the target", async (t) => {
  const place = desk(t);
  const { look, use, run } = answer(place);
  await look();
  place.set({ still: 0, windows: [window(3, "Chat", { front: true }), window(1, "Notes")] });
  const { text } = await use({ do: "click", ref: "e1" });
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
  const place = desk(t, { silent: "parts", times: { answers: 150 } });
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
