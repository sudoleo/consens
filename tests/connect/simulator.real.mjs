/**
 * The simulator tools against a real device of this Mac: they build a small app
 * (simulator_app/), use it, turn it and let it crash. It takes Xcode and about
 * half a minute, so it runs by hand only:
 *
 *   node tests/connect/simulator.real.mjs [name or id of a simulator]
 *
 * Without one it makes a device of its own and deletes it afterwards. The
 * pictures of each step stay in the folder it names at the end.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Simulators } from "../../connect/simulator.mjs";
import { SimulatorTools } from "../../connect/simulator_tool.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Below /var, a path that simctl takes for one of the device.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consens-simulator-"));
const all = new Simulators({ dir: path.join(dir, "helper"), log: (...said) => console.log("log", ...said) });
let device = process.argv[2] || "";
let made = "";
if (!device) {
  const { stdout, stderr } = await all.xcode.simctl(["create", "consens-test", "com.apple.CoreSimulator.SimDeviceType.iPhone-17"]);
  made = device = stdout.trim();
  assert.ok(device, stderr);
}

const files = [];
const events = [];
const run = {
  chat: "chat", entry: {}, folder: dir, turn: { id: "turn" }, writer: { handle: (event) => events.push(event) },
};
const runs = {
  running: new Map([["chat", run]]), underWay() {}, may: () => true, log: (...said) => console.log("log", ...said),
  store: { saveFile: (_chat, file, bytes) => { files.push(file); fs.writeFileSync(path.join(dir, `${files.length}.jpg`), bytes); }, dropFile() {} },
};
const tools = new SimulatorTools(runs, all, { way: () => "free" }, { dir: path.join(dir, "helper") });
const began = Date.now();
async function call(name, input) {
  const at = Date.now();
  const { parts, failed = false } = await tools.call(run.entry, name, input, new AbortController().signal);
  console.log(`\n=== ${name} ${JSON.stringify(input).slice(0, 160)} (${Date.now() - at} ms${failed ? ", failed" : ""})\n${parts[0]}`);
  return { text: parts[0], failed, picture: parts[1] };
}
const ref = (text, name) => new RegExp(`"${name}" \\[(e\\d+)\\]`).exec(text)?.[1];

try {
  const wrong = await call("run_in_simulator", { command: "echo 'App.swift:3:1: error: no such module'; exit 65", app: "Coffee.app", device });
  assert.ok(wrong.failed && wrong.text.includes("no such module"));
  const first = await call("run_in_simulator", { command: `sh "${here}/simulator_app/build.sh" . && echo "$SIMULATOR_ID"`, app: "Coffee.app", device });
  assert.ok(!first.failed && first.picture && ref(first.text, "Add a cup"));
  const more = await call("use_simulator", { steps: [{ do: "tap", ref: ref(first.text, "Add a cup") }, { do: "type", ref: ref(first.text, "New drink"), text: "Größter Tee, yz" }, { do: "key", key: "Enter" }] });
  assert.match(more.text, /"4"/);
  assert.match(more.text, /Größter Tee, yz/);
  assert.match(more.text, /cups: 4/);
  const lies = await call("use_simulator", { steps: [{ do: "rotate", side: "left" }, { do: "appearance", look: "dark" }] });
  assert.match(lies.text, /Picture: 1400×64\d/);
  const tapped = await call("use_simulator", { steps: [{ do: "tap", ref: ref(lies.text, "Add a cup") }] });
  assert.match(tapped.text, /"5"/);
  const [, x, y] = /"Add a cup" \[e\d+\] at (\d+),(\d+)/.exec(tapped.text);
  assert.match((await call("use_simulator", { steps: [{ do: "tap", x: Number(x), y: Number(y) }] })).text, /"6"/);
  const back = await call("use_simulator", { steps: [{ do: "upright" }, { do: "appearance", look: "light" }] });
  assert.match((await call("use_simulator", { steps: [{ do: "swipe", x: 320, y: 1100, to_x: 320, to_y: 300 }, { do: "swipe", x: 320, y: 500, to_x: 320, to_y: 1200 }] })).text, /All 2 steps/);
  const crash = await call("use_simulator", { steps: [{ do: "tap", ref: ref(back.text, "Crash") }] });
  assert.ok(crash.failed);
  assert.match(crash.text, /Coffee crashed[^]*EXC_/);
  assert.match(crash.text, /Out of beans/);
  const again = await call("use_simulator", { steps: [{ do: "restart" }, { do: "home" }, { do: "open", address: "https://example.org" }] });
  assert.ok(!again.failed);
  console.log(`\nAll of it went through in ${Math.round((Date.now() - began) / 1000)} s. Pictures: ${dir}`);
} finally {
  await all.quit();
  all.close();
  if (made) {
    await all.xcode.shutDown(made);
    await all.xcode.simctl(["delete", made]);
  }
}
