/**
 * How surely and how fast the computer tools fill a form in a real browser
 * (connect/computer_tool.mjs, computer_mac.js): the bar of the search open and
 * closed, a second tab, a field drawn anew, a focus that jumps away, a dialog,
 * and all of it behind the window the person works in. It takes the mouse for
 * about two minutes, with a browser and a profile of its own and a page only
 * this computer has, so it runs by hand on a Mac:
 *
 *   node tests/connect/computer_form.real.mjs <the program of a Chromium> [words of the checks to run]
 */
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Computer } from "../../connect/computer.mjs";
import { ComputerTools } from "../../connect/computer_tool.mjs";
import { sleep, tempDir } from "./helpers.mjs";

const [program, only = ""] = process.argv.slice(2);
if (!program || process.platform !== "darwin") {
  console.error("A Mac and the path of a Chromium are needed.");
  process.exit(2);
}
const PAGE = `<!doctype html><meta charset="utf-8"><title>consens form</title><style>body{font:16px system-ui;margin:40px}label{display:block;margin:14px 0}input,textarea{display:block;width:380px;padding:8px}</style>
<h1>Form</h1><div id="form"></div><div id="editor" contenteditable aria-label="Letter" role="textbox" style="border:1px solid;min-height:40px;width:380px"></div><button id="opens">Open the dialog</button><dialog><label>Reason<input name="reason"></label><button id="shut">Close</button></dialog><script>
const form = document.getElementById("form"), how = new URLSearchParams(location.search).get("how") || "";
const draw = () => { form.innerHTML = '<label>First name<input name="first" value="old first"></label><label>Last name<input name="last" value="old last"></label><label>Town<input name="town" value="old town"></label><label>Note<textarea name="note"></textarea></label>'; };
draw();
const tell = () => navigator.sendBeacon("/state", JSON.stringify({ page: document.title, on: document.activeElement?.name || "", ...Object.fromEntries([...document.querySelectorAll("input,textarea")].map(one => [one.name, one.value])), letter: window.letter || "", pressed: window.pressed || 0 }));
document.getElementById("editor").addEventListener("input", event => { window.letter = event.target.innerText; });
document.addEventListener("input", tell);
document.addEventListener("focusin", event => {
  // The page is quicker than whoever types: it draws the field anew, or sends the focus on.
  if (how === "anew" && event.target.name === "last" && !window.did) { window.did = 1; setTimeout(() => { const old = event.target, fresh = old.cloneNode(); old.replaceWith(fresh); fresh.focus(); fresh.select(); }, 60); }
  if (how === "jumps" && event.target.name === "last") setTimeout(() => document.querySelector("[name=town]").focus(), 30);
  if (how === "later" && event.target.name === "note" && !window.did) { window.did = 1; setTimeout(() => document.querySelector("[name=town]").focus(), 700); }
  tell();
});
document.getElementById("opens").onclick = event => { window.pressed = event.isTrusted ? (window.pressed || 0) + 1 : -1; tell(); document.querySelector("dialog").showModal(); };
document.getElementById("shut").onclick = () => document.querySelector("dialog").close();
tell();
</script>`;
let state = {};
const server = http.createServer((request, response) => {
  if (request.method === "POST") {
    let body = "";
    request.on("data", (part) => { body += part; }).on("end", () => { state = JSON.parse(body); response.end(); });
  } else response.setHeader("Content-Type", "text/html").end(request.url.startsWith("/other") ? "<!doctype html><title>Other tab</title><input autofocus aria-label=Elsewhere name=elsewhere>" : PAGE);
});
await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
const base = `http://127.0.0.1:${server.address().port}`;

const dir = tempDir();
const computer = new Computer({ dir, closed: ["consens.io"], log: (...said) => console.log("log", ...said) });
const entry = { chat: "c1" };
const run = { entry, chat: "c1", turn: { id: "t1" }, over: false, stopping: "", writer: { handle() {} }, holds: { ask: async () => ({ action: "continue" }) } };
const runs = { running: new Map([["c1", run]]), underWay() {}, may: () => true, log: (...said) => console.log("log", ...said), store: { saveFile() {}, dropFile() {} } };
const tools = new ComputerTools(runs, computer, { way: () => "free", leaves: () => false }, { times: { allows: 1000 }, leave: { on: true } });
let last = "";
let calls = 0;
const call = async (name, input = {}) => {
  const from = performance.now();
  calls += 1;
  const { parts, failed } = await tools.call(entry, name, input, new AbortController().signal);
  last = parts[0];
  console.log(`  ${name} ${(input.steps || []).map((step) => step.do).join(",")} ${Math.round(performance.now() - from)} ms${failed ? " FAILED" : ""}: ${last.split("\n")[0].slice(0, 220)}`);
  return last;
};
const use = (...steps) => call("use_computer", { steps });
const ref = (words) => {
  const line = last.split("\n").find((one) => /Text(Field|Area)|Button|ComboBox/.test(one) && one.includes(`${JSON.stringify(words)} [e`));
  assert.ok(line, `${words} is not in:\n${last}`);
  return /\[(e\d+)\]/.exec(line)[1];
};
let browser = null;
/** The window of a person at work in another program. */
let person = null;
async function works() {
  if (!person) {
    // Not begun by this program itself: such a window counts as a question of consens (computer_mac.js).
    person = spawn("/bin/sh", ["-c", "/usr/bin/osascript -l JavaScript \"$0\" \"$1\" & wait", fileURLToPath(new URL("computer_window.js", import.meta.url)), path.join(tempDir(), "state.json")], { stdio: "ignore", detached: true });
    await sleep(1500);
  }
  const window = (await computer.ask("windows", {})).windows.find(({ title }) => title === "consens test window");
  await computer.ask("bring", { window: window.id });
  await sleep(300);
  const at = await computer.ask("pointer", {});
  assert.equal(at.top, window.id);
  return at;
}
const ends = () => { if (browser) spawnSync("/usr/bin/pkill", ["-9", "-f", browser]); browser = null; };
/** `behind`: as with a person at work in another program, whose window stays in front. */
async function opens(how = "", behind = false) {
  ends();
  await sleep(300);
  state = {};
  browser = tempDir();
  const args = [`--user-data-dir=${browser}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1000,800", "--window-position=120,80", `${base}/?how=${how}`];
  if (behind) spawn("/usr/bin/open", ["-g", "-n", "-a", program.replace(/\/Contents\/MacOS\/[^/]+$/, ""), "--args", ...args], { stdio: "ignore" });
  else spawn(program, args, { stdio: "ignore" });
  for (let i = 0; i < 100 && !state.page; i += 1) await sleep(100);
  await sleep(900);
  if (behind) await works();
  await call("look_at_computer", { window: "consens form" });
}
const WANTED = { first: "Ada", last: "Lovelace", town: "Garmisch-Partenkirchen" };
/** The place of a field in the picture: words for it come from the keyboard. */
const at = (words) => { const [, x, y] = / at (\d+),(\d+)$/.exec(last.split("\n").find((one) => one.includes(`[${ref(words)}]`))); return { x: Number(x), y: Number(y) }; };
const three = () => [["First name", WANTED.first], ["Last name", WANTED.last], ["Town", WANTED.town]].map(([name, text]) => ({ do: "type", ref: ref(name), text, replace: true }));
const filled = async (wanted = WANTED) => { await sleep(250); for (const [name, value] of Object.entries(wanted)) assert.equal(state[name], value, `${name}: ${JSON.stringify(state)}`); };
async function timed(what, work) {
  const [from, before] = [performance.now(), calls];
  await work();
  console.log(`TIME ${what}: ${Math.round(performance.now() - from)} ms, ${calls - before} calls`);
}

const checks = {
  async "three fields"() {
    await opens();
    await timed("three fields", () => use(...three()));
    await filled();
  },
  async "three fields under the bar of the search"() {
    await opens();
    await use({ do: "key", key: "Command+f" });
    assert.match(last, /This is .*consens form/, "the page stays what it works with");
    await timed("three fields under the bar of the search", () => use(...three()));
    await filled();
  },
  async "a field drawn anew gets its words once"() {
    await opens("anew");
    await use(three()[1]);
    await filled({ last: WANTED.last, first: "old first", town: "old town" });
  },
  async "a focus that jumps away leaves the words where they belong"() {
    await opens("jumps");
    await use(three()[1]);
    await filled({ first: "old first", last: WANTED.last, town: "old town" });
  },
  async "with the keyboard a focus that jumps away stops it before the first letter"() {
    await opens("jumps");
    assert.match(await use({ do: "type", ...at("Last name"), text: WANTED.last, replace: true }), /0 of 1 steps done.*cursor does not stand in Last name/);
    await filled({ first: "old first", last: "old last", town: "old town" });
  },
  async "with the keyboard a focus that jumps away later stops the rest"() {
    await opens("later");
    assert.match(await use({ do: "type", ...at("Note"), text: "a long text goes on and on ".repeat(30) }), /0 of 1 steps done.*cursor left the field/);
    await sleep(250);
    // What is on its way when the focus goes can still arrive.
    assert.ok(state.town.length <= "old town".length + 90, state.town);
  },
  async "words without a field go where the cursor was, or nowhere"() {
    await opens();
    await use({ do: "key", key: "Command+f" }, { do: "type", text: "Form" });
    assert.match(last, /TextField "[^"]*" \[e\d+\] = "Form"/);
    await filled({ first: "old first", town: "old town" });
    await use({ do: "key", key: "Escape" }, { do: "type", ref: ref("Town"), text: " a" });
    await use({ do: "type", text: "b" });
    await filled({ town: "old town ab" });
  },
  async "a field of another tab is not written over"() {
    await opens();
    const first = ref("First name");
    await use({ do: "key", key: "Command+t" }, { do: "wait", seconds: 0.5 }, { do: "type", ref: first, text: "wrong", replace: true });
    await filled({ last: "old last", town: "old town" });
    assert.doesNotMatch(last, /= "[^"]*wrong/, "nor is the bar of the new tab");
  },
  async "an editor gets its words with the keyboard"() {
    await opens();
    await use({ do: "type", ref: ref("Letter"), text: "Dear Ada" }, { do: "type", ref: ref("Town"), text: "Bern", replace: true });
    await filled({ letter: "Dear Ada", town: "Bern" });
  },
  async "all of it behind the window of the person"() {
    await opens("", true);
    const before = await works();
    const at = [];
    const watch = setInterval(() => { computer.ask("pointer", {}).then((one) => at.push(one), () => {}); }, 40);
    try {
      await timed("three fields behind", () => use(...three(), { do: "type", ref: ref("Note"), text: "one\ntwo" }, { do: "click", ref: ref("Open the dialog") }));
      await filled({ ...WANTED, note: "one\ntwo", pressed: 1 });
      await use({ do: "type", ref: ref("Reason"), text: "because" });
      await filled({ reason: "because" });
    } finally { clearInterval(watch); }
    for (const one of at) assert.deepEqual([one.x, one.y, one.front, one.top], [before.x, before.y, before.front, before.top], "mouse and window stay");
    console.log(`  watched ${at.length} times`);
  },
  async "what needs the front gives it back"() {
    await opens("", true);
    const before = await works();
    // As if the person had been at work a moment ago.
    tools.times.works = Infinity;
    try { await use({ do: "type", ref: ref("Letter"), text: "Dear Ada" }); } finally { tools.times.works = 60_000; }
    await filled({ letter: "Dear Ada" });
    const after = await computer.ask("pointer", {});
    assert.deepEqual([after.front, after.top], [before.front, before.top]);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 2, "the mouse is where it was");
  },
  async "behind another window of the same browser"() {
    await opens();
    const mark = /This is \[(w\d+)\]/.exec(last)[1];
    const [first, town] = [ref("First name"), ref("Town")];
    await use({ do: "key", key: "Command+n" });
    const { top } = await computer.ask("pointer", {});
    await call("look_at_computer", { window: mark });
    await use({ do: "type", ref: ref("First name"), text: "Ada", replace: true }, { do: "type", ref: ref("Town"), text: "Bern", replace: true });
    assert.ok(first && town);
    assert.match(last, new RegExp(`This is \\[${mark}\\]`));
    await filled({ first: "Ada", last: "old last", town: "Bern" });
    assert.equal((await computer.ask("pointer", {})).top, top, "the window of the person stays in front");
  },
  async "a dialog of the page is the one to fill"() {
    await opens();
    await use({ do: "click", ref: ref("Open the dialog") });
    await use({ do: "type", ref: ref("Reason"), text: "because" });
    await filled({ reason: "because", first: "old first" });
  },
};
let wrong = 0;
try {
  for (const [name, check] of Object.entries(checks)) {
    if (only && !name.includes(only)) continue;
    try { await check(); console.log(`ok   ${name}`); } catch (error) { wrong += 1; console.log(`FAIL ${name}\n${error.message.slice(0, 2500)}`); }
  }
} finally {
  ends();
  if (person) process.kill(-person.pid, "SIGKILL");
  computer.quit();
  server.close();
}
console.log(wrong ? `${wrong} failed` : "all good");
process.exit(wrong ? 1 : 0);
