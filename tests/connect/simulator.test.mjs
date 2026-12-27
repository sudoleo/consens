/** The simulator of a chat and its tools (connect/simulator.mjs, simulator_tool.mjs, xcode.mjs). Xcode and its helper are stand-ins here; simulator.real.mjs has the real ones. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { childEnv } from "../../connect/policy.mjs";
import { chord, Simulators } from "../../connect/simulator.mjs";
import { buildWords, crashWords, SimulatorTools } from "../../connect/simulator_tool.mjs";
import { Xcode } from "../../connect/xcode.mjs";
import { sleep, tempDir, until } from "./helpers.mjs";

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake_simulator.mjs");
const PHONE = { id: "PHONE", name: "iPhone 17", system: "27.2", family: "iPhone", type: "phone", on: false };
const PAD = { id: "PAD", name: "iPad Air", system: "27.2", family: "iPad", type: "pad", on: false };

/** A Mac with these devices. `asked` has every call of simctl. */
function mac({ devices = [PHONE, PAD], simctl = () => ({}), kept } = {}) {
  const dir = tempDir();
  const heard = path.join(dir, "heard");
  fs.writeFileSync(heard, "");
  const asked = [];
  const all = devices.map((one) => ({ ...one }));
  const xcode = {
    there: true, asked, best: Xcode.prototype.best, find: () => "/Xcode", env: childEnv(), listed: null,
    devices: async () => all.map((one) => ({ ...one })), shape: async () => ({ radius: 62, scale: 3, button: false }),
    // The test Mac also runs on Windows, where neither a script with a shebang nor /bin/sh can be spawned.
    helper: async () => [process.execPath, HELPER, heard, String(process.pid)],
    buildCommand: (command) => [process.execPath, "-e", command],
    execute: async () => ({ code: 0, stdout: "en_US\n", stderr: "" }),
    boot: async (id) => { const one = all.find((each) => each.id === id); const was = one.on; one.on = true; asked.push(["boot", id]); return !was; },
    shutDown: async (id) => { all.find((each) => each.id === id).on = false; asked.push(["shutdown", id]); },
    simctl: async (args, _time, more) => { asked.push(more?.input === undefined ? args : [...args, more.input]); return { code: 0, stdout: args[0] === "launch" ? `io.app: ${process.pid}` : "light\n", stderr: "", ...simctl(args) }; },
  };
  const simulators = new Simulators({ xcode, kept });
  return { dir, xcode, asked, simulators, stage: simulators.of("c1"), heard: () => fs.readFileSync(heard, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

/** A page that shows it, as the Pipe brings it. */
function page(stage) {
  const seen = { pictures: [], said: [], closed: false };
  let rest = Buffer.alloc(0);
  const viewer = stage.attach({
    close: () => { seen.closed = true; },
    write: (bytes) => {
      rest = Buffer.concat([rest, bytes]);
      while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32BE(0)) {
        const end = 4 + rest.readUInt32BE(0);
        const [kind, body] = [rest[4], rest.subarray(5, end)];
        rest = rest.subarray(end);
        if (kind === 2) seen.said.push(JSON.parse(body.toString()));
        else {
          const head = body.readUInt16BE(0);
          seen.pictures.push({ ...JSON.parse(body.subarray(2, 2 + head).toString()), data: body.subarray(2 + head).toString() });
        }
      }
    },
  });
  const say = (words) => {
    const body = Buffer.from(JSON.stringify(words));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length, 0);
    viewer.take(Buffer.concat([head, body]));
  };
  return Object.assign(seen, { viewer, say, state: () => seen.said.filter(({ k }) => k === "state").at(-1) });
}

/** An answer that uses the tools. */
function answer(mac_, { way = "free", leaves = false, says = () => ({ action: "continue" }) } = {}) {
  const [events, asked, files] = [[], [], []];
  const entry = { chat: "c1" };
  const run = { entry, chat: "c1", turn: { id: "t1" }, folder: mac_.dir, over: false, stopping: "", writer: { handle: (event) => events.push(event) }, holds: { ask: async (request) => { asked.push(request.command); return says(request); } } };
  const runs = { running: new Map([["c1", run]]), underWay() {}, may: () => true, log() {}, store: { saveFile: (_chat, file, bytes) => files.push({ ...file, bytes }), dropFile() {} } };
  const rights = { way: () => way, leaves: () => leaves };
  const tools = new SimulatorTools(runs, mac_.simulators, rights, { dir: mac_.dir, reports: mac_.dir });
  return { tools, run, entry, events, asked, files, call: (name, input = {}, gone = new AbortController().signal) => tools.call(entry, name, input, gone) };
}

test("a key is named as people write it", () => {
  assert.deepEqual([chord("Enter"), chord("Command+A"), chord("shift+Tab"), chord("?")], [[40], [227, 4], [225, 43], [225, 56]]);
  assert.deepEqual([chord("Hyper+A"), chord("nothing"), chord("")], [null, null, null]);
});

test("whoever opens it chooses a device, and none is touched before that, not even one that runs", async () => {
  const { stage, asked, simulators } = mac();
  const one = page(stage);
  await until(() => one.state()?.phase === "choice");
  assert.deepEqual([one.state().pick, one.state().devices.map(({ name }) => name), asked], ["PHONE", ["iPhone 17", "iPad Air"], []]);
  one.say({ k: "view", w: 600, video: false });
  one.say({ k: "start", id: "PAD" });
  await until(() => one.state()?.phase === "on" && one.pictures.length);
  assert.deepEqual([one.state().device.name, one.state().device.w, one.state().device.h, one.state().letters], ["iPad Air", 402, 874, true]);
  one.viewer.end();
  await simulators.quit();
  assert.deepEqual(asked.filter(([what]) => what === "boot" || what === "shutdown"), [["boot", "PAD"], ["shutdown", "PAD"]], "what this program has started ends with it");

  const running = mac({ devices: [PHONE, { ...PAD, on: true }] });
  const two = page(running.stage);
  await until(() => two.state()?.phase === "choice");
  await sleep(60);
  assert.deepEqual([two.state().pick, running.heard(), running.asked], ["PHONE", [], []], "somebody else can be at the one that runs");
  two.say({ k: "start", id: "PAD" });
  await until(() => two.state().phase === "on");
  await running.simulators.quit();
  assert.equal(running.asked.some(([what]) => what === "shutdown"), false, "one of the person's own goes on");
});

test("the next picture comes once the last ones were seen, and a page that shows no films gets single ones", async () => {
  const { stage, simulators, heard } = mac({ devices: [PHONE] });
  await stage.start();
  const one = page(stage);
  one.say({ k: "view", w: 1206, video: false });
  await until(() => one.pictures.length === 4);
  await sleep(80);
  assert.equal(one.pictures.length, 4, "four may be on their way");
  assert.deepEqual([heard().filter(({ t }) => t === "want").at(-1).width, one.pictures[0].kind], [640, "jpeg"]);
  one.say({ k: "seen", n: 1 });
  await until(() => one.pictures.length > 4);
  one.viewer.end();
  await until(() => heard().some(({ t, on }) => t === "want" && on === false));
  await simulators.quit();
});

test("a finger or a key that is down when the line breaks is let go", async () => {
  const { stage, simulators, heard } = mac({ devices: [PHONE] });
  await stage.start();
  const one = page(stage);
  await until(() => one.state()?.phase === "on");
  one.say({ k: "touch", x: 0.5, y: 7, down: true });
  one.say({ k: "key", code: "KeyA", down: true });
  await until(() => heard().some(({ t }) => t === "key"));
  one.viewer.end();
  await until(() => heard().filter(({ t }) => t === "touch").length === 2 && heard().filter(({ t }) => t === "key").length === 2);
  assert.deepEqual(heard().filter(({ t }) => t === "touch"), [{ t: "touch", x: 0.5, y: 1, down: true }, { t: "touch", x: 0.5, y: 1, down: false }]);
  assert.equal(heard().filter(({ t }) => t === "key").at(-1).down, false);
  await simulators.quit();
});

test("text goes key by key where the keyboard is known, and through the clipboard elsewhere", async () => {
  const { stage, asked, simulators, heard } = mac({ devices: [PHONE] });
  await stage.start();
  await stage.type("Hi");
  assert.equal(asked.some(([what]) => what === "pbcopy"), false);
  await until(() => heard().filter(({ t }) => t === "key").length === 6);
  assert.deepEqual(heard().filter(({ t, down }) => t === "key" && down).map(({ usage }) => usage), [225, 11, 12]);
  await stage.type("Käffchen");
  stage.layout = "de";
  await stage.type("yz");
  assert.deepEqual(asked.filter(([what]) => what === "pbcopy"), [["pbcopy", "PHONE", "Käffchen"], ["pbcopy", "PHONE", "yz"]]);
  await simulators.quit();
});

test("a place in the picture of a turned device is the right one on its screen", async () => {
  const { stage, simulators } = mac({ devices: [PHONE] });
  const tools = answer({ simulators, dir: tempDir() }).tools;
  await stage.start();
  for (const side of [1, 3, 2, 4]) {
    stage.side = side;
    const [x, y] = tools.shown(stage, stage.upright(0.2, 0.7));
    assert.deepEqual([x.toFixed(3), y.toFixed(3)], ["0.200", "0.700"], `side ${side}`);
  }
  stage.side = 3;
  const [part] = stage.boxes({ w: 874, h: 402, parts: [{ role: "Button", label: "A", value: "", id: "", x: 0, y: 0, w: 437, h: 402 }] });
  assert.deepEqual(part.box, [0, 0, 1, 0.5]);
  await simulators.quit();
});

test("one that nobody has used for a while is shut down, and one somebody looks at stays", async () => {
  const { stage, asked, simulators } = mac({ kept: 40 });
  await stage.start();
  const one = page(stage);
  await sleep(120);
  assert.equal(stage.on, true);
  one.viewer.end();
  await until(() => asked.some(([what]) => what === "shutdown"));
  assert.equal(stage.on, false);
  await simulators.quit();
});

test("a computer short of memory gets an unused one back, never one in use or the person's own", async () => {
  const { stage, asked, simulators } = mac();
  const down = () => asked.some(([what]) => what === "shutdown");
  await stage.start();
  const one = page(stage);
  assert.equal(await simulators.rest(0), 0, "somebody looks at it");
  one.viewer.end();
  assert.equal(await simulators.rest(60_000), 0, "just now somebody did");
  simulators.ours.clear();
  assert.equal(await simulators.rest(0), 0, "it was open before");
  simulators.ours.add(stage.device.id);
  assert.equal(await simulators.rest(0), 1);
  assert.deepEqual([stage.on, down()], [false, true]);
  await simulators.quit();
});

test("a chat without commands has no simulator, a locked one only where the person can be asked", () => {
  const there = mac();
  const names = (options) => { const { tools, entry } = answer(there, options); return tools.tools(entry).map(({ name }) => name); };
  const both = ["run_in_simulator", "use_simulator"];
  assert.deepEqual([names({ way: "free" }), names({ way: "asks" }), names({ way: "locked", leaves: true }), names({ way: "locked" }), names({ way: "" })], [both, both, both, [], []]);
  const { tools, entry } = answer(there, { way: "asks" });
  for (const { description } of tools.tools(entry)) assert.ok(description.length < 4096);
  assert.match(tools.tools(entry)[0].description, /The person sees the whole command first/);
  there.xcode.there = false;
  assert.deepEqual(names({ way: "free" }), []);
});

test("an app that is there starts, and the AI gets the picture, what stands on it and a file for the chat", async () => {
  const there = mac();
  const { call, events, files, asked } = answer(there);
  const { parts, failed } = await call("run_in_simulator", { app: "io.consens.sample" });
  assert.equal(failed, false, parts[0]);
  assert.match(parts[0], /^sample is running on iPhone 17 \(iOS 27\.2, id PHONE\)\.\n\nPicture: 644×1400/);
  assert.match(parts[0], /On the screen of Coffee:\n- Button "Add a cup" \[e1\] #add at 322,400\n- TextField "Kind" \[e2\] = "Espresso" at 322,833/);
  assert.match(parts[0], new RegExp(`picture:${files[0].id.slice(0, 12)}`));
  assert.deepEqual([parts[1].type, Buffer.from(parts[1].data, "base64").toString()], ["image", "a still picture"]);
  assert.deepEqual([files[0].kind, files[0].origin.source, asked], ["page_view", "simulator", []]);
  assert.deepEqual(events.map(({ name, state, action, target }) => [name, state, action, target]), [["simulate", "running", "run", "sample"], ["simulate", "succeeded", "run", "sample"]]);
  await there.simulators.quit();
});

test("without a name the AI gets a device nobody uses, and each chat its own", async () => {
  const there = mac({ devices: [{ ...PHONE, on: true }, { ...PHONE, id: "OTHER", name: "iPhone 18 Pro" }, PAD] });
  const { call } = answer(there);
  assert.match((await call("run_in_simulator", { app: "io.consens.sample", command: "require('node:fs').writeFileSync('built', process.env.SIMULATOR_ID)" })).parts[0], /is running on iPhone 18 Pro /);
  assert.equal(fs.readFileSync(path.join(there.dir, "built"), "utf8"), "OTHER", "built for the one it runs on");
  await there.simulators.of("c2").start();
  assert.equal(there.simulators.of("c2").device.id, "PAD");
  await assert.rejects(there.simulators.of("c3").start(), { code: "all_taken" });
  assert.deepEqual(there.asked.filter(([what]) => what === "boot"), [["boot", "OTHER"], ["boot", "PAD"]]);
  await there.simulators.quit();
});

test("a build that fails says its errors first and starts nothing", async () => {
  const there = mac();
  const { call, events } = answer(there);
  const { parts, failed } = await call("run_in_simulator", { app: "io.consens.app", command: "console.log('for', process.env.SIMULATOR_ID); console.error('App.swift:3:1: error: no such thing'); process.exitCode = 65" });
  assert.equal(failed, true);
  assert.match(parts[0], /^The build failed \(exit code 65\)\. The app was not started\.\n\nErrors:\nApp\.swift:3:1: error: no such thing\n\nLast output:/);
  assert.match(parts[0], /for PHONE/);
  assert.equal(there.asked.some(([what]) => what === "launch"), false);
  assert.equal(events.at(-1).state, "failed");
  await there.simulators.quit();
});

test("where a chat asks, nothing happens before the person's yes, and the same is asked once", async () => {
  const there = mac();
  const no = answer(there, { way: "asks", says: () => ({ action: "deny" }) });
  const command = "require('node:fs').writeFileSync('built', '')";
  assert.match((await no.call("run_in_simulator", { app: "io.consens.app", command })).parts[0], /the person did not allow it/);
  assert.match((await no.call("use_simulator")).parts[0], /the person did not allow it/);
  assert.deepEqual([no.asked, there.asked, fs.existsSync(path.join(there.dir, "built"))], [[`${command}\nxcrun simctl launch io.consens.app`, "xcrun simctl boot \"iPhone 17\""], [], false]);

  const yes = answer(there, { way: "asks" });
  for (let i = 0; i < 2; i += 1) assert.equal((await yes.call("run_in_simulator", { app: "io.consens.app", command: "true" })).failed, false);
  await yes.call("use_simulator");
  assert.equal(yes.asked.length, 1);
  await yes.call("run_in_simulator", { app: "io.consens.app", command: "console.log('other')" });
  assert.equal(yes.asked.length, 2, "another command is another question");
  await there.simulators.quit();
});

test("steps are done in order up to the one that fails, and named without what was typed", async () => {
  const there = mac({ devices: [PHONE] });
  const { call, events } = answer(there);
  await call("use_simulator");
  const good = await call("use_simulator", { steps: [{ do: "tap", ref: "e1" }] });
  assert.match(good.parts[0], /^Done\./);
  const [down] = there.heard().filter(({ t }) => t === "touch");
  assert.deepEqual([down.x.toFixed(3), down.y.toFixed(3), down.down], ["0.500", "0.286", true]);
  assert.match((await call("use_simulator", { steps: [{ do: "home" }, { do: "tap", ref: "e99" }, { do: "home" }] })).parts[0], /^1 of 3 steps done\. Step 2 \(tap\) did not work: there is no e99/);
  assert.match((await call("use_simulator", { steps: [{ do: "rotate", side: "left" }, { do: "tap", x: 3, y: 3 }] })).parts[0], /the device was turned since the last picture/);
  assert.match((await call("use_simulator", { steps: [{ do: "open", address: "file:///etc/passwd" }] })).parts[0], /`address` needs its scheme/);
  await call("use_simulator", { steps: [{ do: "type", ref: "e2", text: "secret" }] });
  assert.equal(JSON.stringify(events).includes("secret"), false);
  assert.deepEqual(events.filter(({ state }) => state === "running").map(({ action, target }) => [action, target]).slice(0, 2), [["look", undefined], ["tap", "Add a cup"]]);
  for (const steps of ["tap", [{}], [{ do: "erase" }], Array(21).fill({ do: "home" })]) assert.equal((await call("use_simulator", { steps })).failed, true);
  await there.simulators.quit();
});

test("the AI taps nothing blind after the person had it in their hand", async () => {
  const there = mac({ devices: [PHONE] });
  const { call } = answer(there);
  await call("use_simulator");
  const one = page(there.stage);
  one.say({ k: "touch", x: 0.1, y: 0.1, down: true });
  one.say({ k: "touch", x: 0.1, y: 0.1, down: false });
  one.viewer.end();
  await sleep(20);
  const before = there.heard().filter(({ t }) => t === "touch").length;
  assert.match((await call("use_simulator", { steps: [{ do: "tap", ref: "e1" }] })).parts[0], /^The person used the simulator themselves since you last looked, so none of the steps was done/);
  assert.equal(there.heard().filter(({ t }) => t === "touch").length, before);
  assert.match((await call("use_simulator", { steps: [{ do: "tap", ref: "e1" }] })).parts[0], /^Done/);
  await there.simulators.quit();
});

test("a build says what is wrong before its last lines", () => {
  const words = buildWords(["a.swift:1: error: one", "a.swift:1: error: one", ...Array(60).fill("note"), "** BUILD FAILED **"].join("\n"), true);
  assert.match(words, /^Errors:\na\.swift:1: error: one\n\nLast output:/);
  assert.match(words, /BUILD FAILED \*\*$/);
  assert.match(buildWords("fine", false), /^Last output:\nfine$/);
});

test("a crash is told by its reason and the app's own lines", () => {
  const report = `{"app_name":"Coffee"}\n${JSON.stringify({
    procName: "Coffee", exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, asi: { "libswiftCore.dylib": ["Fatal error: Out of beans"] }, faultingThread: 0,
    usedImages: [{ name: "libswiftCore.dylib" }, { name: "Coffee" }], threads: [{ frames: [...Array(8).fill({ imageIndex: 0, symbol: "deep" }), { imageIndex: 1, symbol: "Shop.brew()", sourceFile: "app.swift", sourceLine: 35 }] }],
  })}`;
  const words = crashWords(report);
  assert.match(words, /^EXC_BREAKPOINT \(SIGTRAP\)\nFatal error: Out of beans\n/);
  assert.match(words, /Coffee: Shop\.brew\(\) app\.swift:35$/);
});

test("two chats share the helper build but start it for their own device", async () => {
  const xcode = new Xcode({ dir: tempDir(), find: () => "/Xcode Beta" });
  let builds = 0;
  xcode.make = async () => { builds += 1; return "/a folder/helper"; };
  assert.deepEqual(await Promise.all([xcode.helper("PHONE"), xcode.helper("PAD")]), [
    ["/a folder/helper", "PHONE", "/Xcode Beta"], ["/a folder/helper", "PAD", "/Xcode Beta"],
  ]);
  assert.equal(builds, 1);
  assert.deepEqual(xcode.buildCommand("echo $SIMULATOR_ID"), ["/bin/sh", "-c", "echo $SIMULATOR_ID"]);
});

test("the devices are those of iOS, the running one first, and a broken Xcode says what to do", async () => {
  const list = { devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [{ udid: "A", name: "iPhone 16", state: "Booted", deviceTypeIdentifier: "x.iPhone-16" }],
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [{ udid: "B", name: "iPhone 18 Pro", state: "Shutdown", deviceTypeIdentifier: "x.iPhone-18-Pro" }, { udid: "C", name: "iPhone 17", state: "Shutdown", deviceTypeIdentifier: "x.iPhone-17" }],
    "com.apple.CoreSimulator.SimRuntime.watchOS-27-0": [{ udid: "W", name: "Watch", state: "Shutdown", deviceTypeIdentifier: "x.Apple-Watch" }],
  } };
  let result = { code: 0, stdout: JSON.stringify(list), stderr: "" };
  const xcode = new Xcode({ dir: tempDir(), find: () => "/Xcode", execute: async () => result });
  const devices = await xcode.devices();
  assert.deepEqual(devices.map(({ id, system, on }) => [id, system, on]), [["A", "26.4", true], ["B", "27.2", false], ["C", "27.2", false]]);
  assert.deepEqual([xcode.best(devices, { taken: ({ on }) => on }).id, xcode.best(devices, { taken: ({ id }) => id === "C" }).id, xcode.best(devices, { last: "B" }).id], ["C", "A", "B"]);
  result = { code: 69, stdout: "", stderr: "You have not agreed to the Xcode license agreements" };
  await assert.rejects(xcode.devices({ fresh: true }), { code: "setup" });
  await assert.rejects(new Xcode({ dir: tempDir(), find: () => "" }).devices(), { code: "no_xcode" });
});
