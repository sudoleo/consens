/**
 * The tools that use this computer (connect/computer_tool.mjs) on a real
 * screen, with a window of their own. It takes the mouse for some seconds, so it runs by
 * hand and in the job `computer` of .github/workflows/desktop.yml:
 *
 *   node tests/connect/computer.real.mjs [folder for pictures]
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Computer } from "../../connect/computer.mjs";
import { ComputerTools } from "../../connect/computer_tool.mjs";
import { killTree, POWERSHELL } from "../../connect/process.mjs";
import { sleep, tempDir } from "./helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mac = process.platform === "darwin";
const dir = tempDir();
const file = path.join(dir, "state.json");
const pictures = process.argv[2] || "";
if (pictures) fs.mkdirSync(pictures, { recursive: true });
// Behind a shell, for a script this program begins itself counts as a question of consens.
const window = mac ? spawn("/bin/sh", ["-c", "/usr/bin/osascript -l JavaScript \"$0\" \"$1\" & wait", path.join(HERE, "computer_window.js"), file], { stdio: "inherit", detached: true })
  : spawn(POWERSHELL, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", path.join(HERE, "computer_window.ps1"), file], { stdio: "inherit" });
const state = () => JSON.parse(fs.readFileSync(file, "utf8"));
const settled = async () => { await sleep(350); return state(); };

const computer = new Computer({ dir, closed: ["consens.io"], log: (...said) => console.log("log", ...said) });
const entry = { chat: "c1" };
const shots = [];
const run = { entry, chat: "c1", turn: { id: "t1" }, over: false, stopping: "", writer: { handle() {} }, holds: { ask: async () => ({ action: "continue" }) } };
const runs = { running: new Map([["c1", run]]), underWay() {}, may: () => true, log: (...said) => console.log("log", ...said), store: { saveFile: (_chat, one, bytes) => shots.push(bytes), dropFile() {} } };
// In front of a real person nobody waits two minutes for a yes.
const tools = new ComputerTools(runs, computer, { way: () => "free", leaves: () => false }, { times: { allows: 1000 }, leave: { on: true } });
let last = "";
const call = async (name, input = {}) => {
  const from = performance.now();
  const { parts, failed } = await tools.call(entry, name, input, new AbortController().signal);
  last = parts[0];
  const picture = parts.find((part) => part.type === "image");
  console.log(`${name} ${(input.steps || []).map((step) => step.do).join(",")} ${Math.round(performance.now() - from)} ms${failed ? ` FAILED ${last}` : ""}${picture ? "" : " (no picture)"}`);
  if (failed && computer.said) console.log(computer.said);
  return { text: last, failed, picture };
};
const use = (...steps) => call("use_computer", { steps });
const ref = (words) => {
  const line = last.split("\n").find((one) => one.includes(`${JSON.stringify(words)} [e`));
  assert.ok(line, `${words} is not in:\n${last.slice(last.indexOf("This is ["))}`);
  return /\[(e\d+)\]/.exec(line)[1];
};
const done = (words) => assert.match(words, /^(Done\.|All \d+ steps done\.)/m, words);

const checks = {
  async "it finds the window and what stands in it"() {
    const { failed } = await call("look_at_computer", { window: "consens test window" });
    assert.equal(failed, false);
    for (const name of ["Press me", "Agree", "Name", "Secret", "Color", "Volume", "Notes"]) ref(name);
    assert.match(last, /"Secret" \[e\d+\].*password/);
    assert.doesNotMatch(last, /Row 40"/, "what is not on the screen is left out");
  },
  async "a button, a checkbox and a double click"() {
    done((await use({ do: "click", ref: ref("Press me") })).text);
    done((await use({ do: "click", ref: ref("Agree") })).text);
    done((await use({ do: "click", ref: ref("Pad"), count: 2 })).text);
    done((await use({ do: "click", ref: ref("Pad"), button: "right" })).text);
    const { presses, agree, doubles, rights } = await settled();
    assert.deepEqual({ presses, agree, doubles, rights }, { presses: 1, agree: true, doubles: 1, rights: 1 });
  },
  async "text with every kind of sign, in place of what was there and at the cursor"() {
    done((await use({ do: "type", ref: ref("Name"), text: "Zoë Müßig-Yılmaz 你好 👍 @€{}\\~", replace: true })).text);
    const words = `Ein langer Satz, der zeigt, dass nichts verloren geht: ${"abcxyz 0123 ".repeat(20)}Ende.\nZweite Zeile\tmit Tab`;
    done((await use({ do: "type", ref: ref("Notes"), text: words })).text);
    const { name, notes } = await settled();
    assert.equal(name, "Zoë Müßig-Yılmaz 你好 👍 @€{}\\~");
    assert.equal(notes, words);
  },
  async "keys and shortcuts of this keyboard"() {
    const main = mac ? "Command" : "Control";
    // The field of this window knows no Control+A, as in older programs.
    const all = mac ? "Command+a" : "Home Shift+End";
    done((await use({ do: "click", ref: ref("Name") }, { do: "key", key: `${all} ${main}+x` }, { do: "key", key: `${main}+v ${main}+v` })).text);
    assert.equal((await settled()).name, "Zoë Müßig-Yılmaz 你好 👍 @€{}\\~".repeat(2));
    done((await use({ do: "key", key: `${main}+z` }, { do: "key", key: "End Backspace" })).text);
    assert.match((await use({ do: "key", key: "Hyper+q" })).text, /there is no key Hyper\+q/);
  },
  async "no password"() {
    const { text } = await use({ do: "type", ref: ref("Secret"), text: "geheim" });
    assert.match(text, /password field/);
    assert.match((await use({ do: "click", ref: ref("Secret") }, { do: "type", text: "geheim" })).text, /1 of 2 steps done.*password field/);
    assert.equal((await settled()).secret, "");
  },
  async "a choice from a list that opens"() {
    await use({ do: "click", ref: ref("Color") });
    done((await use({ do: "click", ref: ref("Blue") })).text);
    assert.equal((await settled()).color, "Blue");
  },
  async "dragging a slider and scrolling"() {
    const { view } = run.computer;
    const line = last.split("\n").find((one) => one.includes('"Volume"'));
    if (view) {
      const [, x, y] = /at (-?\d+),(-?\d+)/.exec(line);
      const wide = (110 / view.across) * view.w * (view.across > 700 ? view.across / 580 : 1);
      done((await use({ do: "drag", x: Number(x) - Math.round(wide), y: Number(y), to_x: Number(x), to_y: Number(y), seconds: 0.4 })).text);
      const { volume } = await settled();
      assert.ok(volume > 30 && volume < 70, `the slider stands at ${volume}`);
    }
    const before = (await settled()).top;
    done((await use({ do: "scroll", ref: ref(mac ? "Row 2" : "Rows"), by: 300 })).text);
    assert.notEqual((await settled()).top, before);
  },
  async "the menu bar, the size of the window, and what is not there"() {
    if (mac) {
      done((await use({ do: "menu", path: ["File", "Save..."] })).text);
      assert.equal((await settled()).saves, 1);
      assert.match((await use({ do: "menu", path: ["File", "Nothing"] })).text, /no menu entry Nothing\nSave…/);
    }
    done((await use({ do: "place", x: 200, y: 160, width: 640, height: 520 })).text);
    const { w, h } = run.computer.open.find(({ id }) => id === run.computer.target);
    assert.deepEqual([w, h], [640, 520]);
    assert.match((await use({ do: "click", ref: "e999" })).text, /0 of 1 steps done/);
  },
  async "a picture shows the window"() {
    const { picture, text } = await call("look_at_computer");
    if (!picture) return console.log("  no leave to see the screen here");
    assert.match(text, /Picture: \d+×\d+/);
    assert.ok(picture.data.length > 5000);
    if (pictures) shots.forEach((bytes, index) => fs.writeFileSync(path.join(pictures, `computer-${String(index + 1).padStart(2, "0")}.jpg`), bytes));
    return undefined;
  },
};

let wrong = 0;
if (!mac) {
  const { program, args, first } = computer.begins();
  const { childEnv } = await import("../../connect/policy.mjs");
  const time = (name, options) => new Promise((done) => {
    const from = performance.now();
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
    child.stdout.once("data", () => { console.log(`way ${name}: ${Math.round(performance.now() - from)} ms`); child.stdin.end(); });
    child.on("close", done);
    child.stdin.write(first);
  });
  const missing = Object.keys(process.env).filter((name) => !(name in childEnv()));
  console.log("way missing", missing.join(" "));
  await time("made", {});
  await time("plain", {});
  await time("hidden", { windowsHide: true });
  await time("home", { cwd: os.homedir() });
  await time("env", { env: childEnv() });
  await time("env and the modules of Windows alone", { env: { ...childEnv(), PSModulePath: path.join(path.dirname(POWERSHELL), "Modules") } });
  args.push(args.pop().replace("Test-Path -LiteralPath $file", "[IO.File]::Exists($file)"));
  await time("env without a command", { env: childEnv() });
  const some = missing.filter((name) => !/^(GITHUB|RUNNER|ACTIONS|ANDROID|JAVA|GOROOT|npm_|INPUT)/i.test(name));
  for (let i = 0; i < some.length; i += 8) await Promise.all(some.slice(i, i + 8).map((name) => time(`env and ${name}`, { env: { ...childEnv(), [name]: process.env[name] } })));
}
try {
  for (let i = 0; i < 100 && !fs.existsSync(file); i += 1) await sleep(200);
  await sleep(500);
  for (const time of ["first", "next"]) {
    const from = performance.now();
    await computer.start().catch((error) => console.log(error.message, computer.said));
    const up = performance.now();
    await computer.ask("state").catch((error) => console.log(error.message, computer.said));
    console.log(`the ${time} start ${Math.round(up - from)} ms, its first answer ${Math.round(performance.now() - up)} ms`);
    if (computer.hands?.said) console.log(computer.hands.said);
    if (time === "first") { computer.quit(); await sleep(1000); }
  }
  for (const [name, check] of Object.entries(checks)) {
    try {
      // What a check before this one left as the last look can be another window.
      await call("look_at_computer", { window: "consens test window" });
      await check();
      console.log(`ok   ${name}`);
    } catch (error) {
      wrong += 1;
      console.log(`FAIL ${name}\n${error.message.slice(0, 3000)}`);
    }
  }
} finally {
  const { child } = computer.hands || {};
  computer.quit();
  killTree(window.pid);
  // Windows removes no folder with a program in it that still runs.
  if (child && child.exitCode === null) await Promise.race([new Promise((resolve) => { child.once("close", resolve); }), sleep(5000)]);
}
console.log(wrong ? `${wrong} of ${Object.keys(checks).length} failed` : "all good");
process.exit(wrong ? 1 : 0);
