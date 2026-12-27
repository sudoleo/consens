/**
 * The tools with which the AI of a chat builds an app into the iOS simulator
 * and uses it there (simulator.mjs): it sees the screen, what stands on it, what
 * the app wrote and why it crashed.
 *
 * An app in the simulator is a program of this Mac with the person's rights:
 * no lock of a chat reaches it (contained.mjs), and the simulator has a browser
 * of its own. So it is free only where the chat may use the whole computer. Else
 * the person is asked once in each answer, and once more for every command that
 * builds something.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

import { questioned } from "./pause.mjs";
import { privateDir } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { killTree, lives, run as execute } from "./process.mjs";
import { chord } from "./simulator.mjs";
import { NoSimulator, WHY } from "./xcode.mjs";

const RUN = "run_in_simulator";
const USE = "use_simulator";
const COMMAND_CHARS = 8000;
const MOST_STEPS = 20;
/** The longer side of the picture the AI sees. A larger one would be made smaller on its way, and its places would no longer fit. */
const LONGEST = 1400;
/** The one the person finds under the step. */
const SHARP = 2000;
const MOST_PICTURES = 60;
const PARTS_CHARS = 9000;
const LOG_LINES = 40;
const LOG_CHARS = 4000;
const BUILD_CHARS = 9000;
const KEPT_CHARS = 2000;
const COMES_UP = 12_000;
const RESTS = 2500;
/** The system writes the report of a crash a moment later. */
const REPORT = 6000;
const REPORTS = path.join(os.homedir(), "Library/Logs/DiagnosticReports");
const SIZES = ["extra-small", "small", "medium", "large", "extra-large", "extra-extra-large", "extra-extra-extra-large", "accessibility-medium", "accessibility-extra-extra-extra-large"];

const DO = {
  tap: "presses the element `ref`, or the place `x`, `y` of the picture, and holds it for `seconds` if given", swipe: "draws a finger from `ref` or `x`, `y` to `to_x`, `to_y` in `seconds`, 0.3 without them. To scroll down, swipe up", pinch: "moves two fingers around `ref` or `x`, `y`: `scale` 2 makes it twice as large, 0.5 half",
  type: "writes `text` where the cursor is, or into the field `ref` after pressing it", key: "presses `key`, such as Enter, Backspace or Command+A", home: "goes to the home screen", rotate: "turns the device to the `side` left or right", upright: "stands it upright again",
  appearance: "switches to `look`, light or dark", text_size: `makes the system's text \`size\`: ${SIZES.join(", ")}`, open: "opens `address`, a link of the app or a web page", restart: "starts the app anew", wait: "waits `seconds`, 10 at most",
};

const pause = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
const refused = (reason) => ({ parts: [reason], failed: true });
const object = (properties, required = []) => ({ type: "object", additionalProperties: false, required, properties });
class Wrong extends Error {}
const flat = (text, most) => String(text ?? "").replace(/[\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim().slice(0, most).toWellFormed();
/** The last lines of a file that may be large. */
function tail(file, from = 0) {
  try {
    const { size } = fs.statSync(file);
    const start = Math.max(from, size - 64 * 1024);
    const bytes = Buffer.alloc(size - start);
    const open = fs.openSync(file, "r");
    fs.readSync(open, bytes, 0, bytes.length, start);
    fs.closeSync(open);
    return { text: bytes.toString("utf8"), size };
  } catch {
    return { text: "", size: from };
  }
}
const lastLines = (text, lines, chars) => text.trimEnd().split("\n").slice(-lines).map((line) => line.slice(0, 600)).join("\n").slice(-chars).toWellFormed();

/** What a build said, with what went wrong first: its last lines alone rarely name it. */
export function buildWords(output, failed) {
  const lines = output.split("\n");
  const wrong = failed ? [...new Set(lines.filter((line) => /(^|\s)(fatal )?error:/i.test(line)).map((line) => line.trim().slice(0, 500)))].slice(0, 25) : [];
  return [wrong.length && `Errors:\n${wrong.join("\n")}`, `Last output:\n${lastLines(output, failed ? 30 : 5, 3000)}`].filter(Boolean).join("\n\n").slice(0, BUILD_CHARS);
}

/** What the report of a crash says that helps to find it. */
export function crashWords(report) {
  const { exception = {}, termination = {}, asi = {}, threads = [], faultingThread: at = 0, usedImages: images = [], lastExceptionBacktrace: thrown, procName: name } = JSON.parse(report.slice(report.indexOf("\n") + 1));
  const said = Object.values(asi).flat().join(" ");
  const frames = (thrown || threads[at]?.frames || []).map(({ imageIndex, symbol, sourceFile, sourceLine }) => ({ image: images[imageIndex]?.name || "?", symbol, place: sourceFile ? ` ${sourceFile}:${sourceLine}` : "" })).filter(({ symbol }) => symbol && symbol !== "<deduplicated_symbol>");
  // Where the app's own code stands is what counts, and it can lie deep below that of the system.
  const shown = frames.filter(({ image }, index) => index < 6 || image === name || /\.debug\.dylib$/.test(image)).slice(0, 14);
  return [[exception.type, exception.signal && `(${exception.signal})`, termination.indicator, exception.subtype].filter(Boolean).join(" "), flat(said, 800), ...shown.map(({ image, symbol, place }) => `  ${image}: ${flat(symbol, 200)}${place}`)].filter(Boolean).join("\n");
}

export class SimulatorTools {
  /** `rights`: the ProjectTools of this program, for the two ask the same of a chat. */
  constructor(runs, all, rights, { dir, reports = REPORTS } = {}) {
    Object.assign(this, { runs, all, rights, dir, reports });
  }

  /** "free", "asks", or "" for a chat that cannot have an app in the simulator: one without commands, and one whose commands are locked in and who is never asked. */
  way(entry) {
    const way = this.all.there ? this.rights.way(entry) : "";
    return way === "locked" ? (this.rights.leaves(entry) ? "asks" : "") : way;
  }

  tools(entry) {
    const way = this.way(entry);
    if (!way) return [];
    const tool = (name, title, description, inputSchema) => ({ name, description, inputSchema, annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: false } });
    return [
      tool(RUN, "Run in the simulator", [
        "Starts an iOS app in the iOS simulator of this Mac and shows how it looks: a picture, what stands on the screen as text with a mark such as [e5] on each element, and what the app wrote. The person can have the same simulator beside the chat, live and theirs to use.",
        "`command` builds the app first, in the working folder and with the person's own rights. `$SIMULATOR_ID` is the device there, for instance: xcodebuild -project App.xcodeproj -scheme App -destination \"platform=iOS Simulator,id=$SIMULATOR_ID\" -derivedDataPath build -quiet build",
        "`app` is the path of what was built, such as build/Build/Products/Debug-iphonesimulator/App.app, or the bundle id of an app that is installed there already.",
        ...(way === "asks" ? ["The person sees the whole command first and can say no. The same one is not asked about twice in an answer."] : []),
      ].join("\n"), object({
        app: { type: "string" }, command: { type: "string" },
        device: { type: "string", description: "The name or id of a simulator. Without it: the one this chat has, else an iPhone nobody uses. One that is running already can belong to somebody else's work" },
      }, ["app"])),
      tool(USE, "Use the simulator", [
        "Does what a person would do in the simulator, one step after the other up to the first that does not work, and returns the screen as `run_in_simulator` does. Without `steps` it only looks.",
        "A step is one of:",
        ...Object.entries(DO).map(([name, words]) => `- ${name}: ${words}`),
        "Places are pixels of the last picture. Marks are those of the last look.",
      ].join("\n"), object({
        steps: {
          type: "array", maxItems: MOST_STEPS,
          items: object({
            do: { type: "string", enum: Object.keys(DO) }, ref: { type: "string" }, x: { type: "number" }, y: { type: "number" }, to_x: { type: "number" }, to_y: { type: "number" }, scale: { type: "number" }, seconds: { type: "number" },
            text: { type: "string" }, key: { type: "string" }, side: { type: "string", enum: ["left", "right"] }, look: { type: "string", enum: ["light", "dark"] }, size: { type: "string", enum: SIZES }, address: { type: "string" },
          }, ["do"]),
        },
      })),
    ];
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    const { app, command = "", device = "", steps = [] } = input;
    const starts = name === RUN;
    if (starts && (typeof app !== "string" || !app.trim() || typeof command !== "string" || typeof device !== "string")) return refused("`app` is needed. Nothing was started.");
    if (command.length > COMMAND_CHARS || command.includes("\0")) return refused("This command is too long. Put it into a script in the working folder. Nothing was started.");
    if (!starts && (!Array.isArray(steps) || steps.length > MOST_STEPS || !steps.every((step) => DO[step?.do]))) return refused(`\`steps\` must be a list of up to ${MOST_STEPS} steps.`);
    this.runs.underWay(run);
    run.came = true;
    run.simulator ||= { calls: 0, pictures: 0, allowed: new Set(), line: Promise.resolve() };
    const seat = run.simulator;
    const turn = seat.line.then(() => this.turn(run, seat, starts ? { app: app.trim(), command: command.trim(), device: device.trim() } : { steps }, gone));
    seat.line = turn.catch(() => {});
    let leave;
    const left = new Promise((resolve) => { leave = () => resolve(refused("This was cut off.")); gone.addEventListener("abort", leave, { once: true }); });
    try {
      return await Promise.race([turn, left]);
    } finally {
      gone.removeEventListener("abort", leave);
    }
  }

  async turn(run, seat, wanted, gone) {
    if (run.over || gone.aborted) return refused("No answer is running in this chat.");
    const stage = this.all.of(run.chat);
    stage.run = run;
    seat.calls += 1;
    const id = `simulator-${seat.calls}`;
    const what = this.words(stage, wanted);
    const show = (state, more = {}) => {
      if (run.over) return;
      const event = { k: "tool", id, name: "simulate", state, ...what, ...more };
      this.runs.after?.heard(run, event);
      run.writer.handle(event);
      run.heard = Date.now();
    };
    show("running");
    // A build takes minutes in which nothing is heard of the provider program.
    const waits = setInterval(() => { run.heard = Date.now(); }, 60_000);
    const said = [];
    try {
      if (wanted.app) await this.launch(run, seat, stage, wanted, said, gone);
      else await this.use(run, seat, stage, wanted.steps, said, gone);
      if (run.over || gone.aborted) return refused("This was cut off.");
      const seen = await this.see(run, seat, stage, said);
      const { app } = stage;
      show(seen.failed ? "failed" : "succeeded", { ...(app ? { title: app.name } : {}), device: stage.device?.name, output: seen.text, page: seen.text.slice(0, KEPT_CHARS).toWellFormed(), ...(seen.file ? { view: seen.file } : {}), ...(app && !app.over ? { app: app.id } : {}) });
      const shows = seen.file && `This picture in your answer: ![what it shows](picture:${seen.file.id.slice(0, 12)})`;
      return { parts: [[seen.text, shows].filter(Boolean).join("\n\n"), ...(seen.picture ? [{ type: "image", data: seen.picture, mimeType: "image/jpeg" }] : [])], failed: seen.failed };
    } catch (error) {
      const known = error instanceof NoSimulator;
      const text = [...said, error instanceof Wrong ? error.message : known ? [WHY[error.code], error.detail].filter(Boolean).join("\n") : "The simulator could not be used: an error in the program on this computer."].join("\n\n");
      show("failed", { ...(known ? { reason: error.code } : {}), output: text, page: text.slice(0, KEPT_CHARS).toWellFormed() });
      if (!known && !(error instanceof Wrong)) this.runs.log("simulator_failed", { error: error.code || error.name });
      return refused(text);
    } finally {
      clearInterval(waits);
      stage.working = Math.max(0, stage.working - (seat.works ? 1 : 0));
      seat.works = false;
      stage.tell();
      stage.rests();
    }
  }

  /** What the line in the chat says of a call. Never what was typed. */
  words(stage, { app, command, steps }) {
    if (app) return { action: "run", target: flat(path.basename(app, ".app").split(".").at(-1), 80), ...(command ? { command } : {}) };
    const doing = steps.filter((step) => step.do !== "wait");
    if (!doing.length) return { action: "look" };
    if (doing.length > 1) return { action: "use" };
    const [{ do: action, ref, key, address, look, side }] = doing;
    const target = ref ? stage.parts?.get(ref)?.name : { key, open: address, appearance: look, rotate: side }[action];
    return { action, ...(target ? { target: flat(target, 100) } : {}) };
  }

  /** Nobody is asked twice for the same in one answer. */
  async leave(run, seat, command, gone, known = command) {
    const way = this.way(run.entry);
    if (way === "free" || (way && seat.allowed.has(known))) return;
    if (!way) throw new Wrong("This chat may not use the simulator any more.");
    const { action, text } = await questioned(run, { command, why: "", folder: "", stays: true }, new Promise((resolve) => { gone.addEventListener("abort", resolve, { once: true }); }));
    if (action !== "continue") throw new Wrong(text ? `Nothing was done. The person says: ${text}` : `Nothing was done: ${action === "deny" ? "the person did not allow it" : "the person did not answer"}.`);
    // A yes can take an hour, and by then the chat may have other rights.
    if (!this.runs.may(run) || !this.way(run.entry)) throw new Wrong("Nothing was done: the access of this chat has changed.");
    // Whoever has let an app in there lets the AI use it as well.
    seat.allowed.add(command).add(USE);
  }

  works(seat, stage) {
    if (seat.works) return;
    seat.works = true;
    stage.working += 1;
    stage.tell();
  }

  // --- An app comes in ---------------------------------------------------------------------

  async launch(run, seat, stage, { app, command, device }, said, gone) {
    // "com.example.app" is the name of an app and "Coffee.app" a folder.
    const file = app.includes("/") || (app.endsWith(".app") && !/^[a-z][\w-]*(\.[\w-]+){2,}$/.test(app)) ? path.resolve(run.folder, app) : "";
    const wanted = await this.device(device);
    await this.leave(run, seat, [command, file ? `xcrun simctl install "${path.relative(run.folder, file).startsWith("..") ? file : path.relative(run.folder, file)}"` : `xcrun simctl launch ${app}`].filter(Boolean).join("\n"), gone);
    this.works(seat, stage);
    // Chosen once: the build is for this one.
    const id = wanted || (await this.free(stage)).id;
    const starts = stage.start(id);
    starts.catch(() => {});
    if (command) {
      const { code, output } = await this.build(command, run.folder, id, gone);
      if (gone.aborted) return;
      if (code !== 0) throw new Wrong(`The build failed${Number.isInteger(code) ? ` (exit code ${code})` : ""}. The app was not started.\n\n${buildWords(output, true)}`);
      said.push(`The build went through.${/warning:/i.test(output) ? ` ${new Set(output.match(/^.*warning:.*$/gim)).size} warnings.` : ""}`);
    }
    const bundle = file ? await this.about(file) : { id: app, name: "" };
    await starts;
    if (gone.aborted) return;
    const { xcode } = this.all;
    if (file) {
      const { code, stderr } = await xcode.simctl(["install", stage.device.id, file], 120_000);
      if (code !== 0) throw new Wrong(`The app could not be installed.\n${lastLines(stderr, 12, 1500)}`);
    }
    await this.begin(stage, { ...bundle, device: stage.device.id });
    said.push(`${stage.app.name} is running on ${stage.device.name} (iOS ${stage.device.system}, id ${stage.device.id}).`);
    await this.comes(stage, gone);
  }

  /** The device a chat gets that has none yet, and whose name the person is asked about. */
  async free(stage) {
    const devices = await this.all.xcode.devices();
    const one = devices.find(({ id }) => id === stage.device?.id) || this.all.best(devices, stage);
    if (!one) throw new NoSimulator(devices.length ? "all_taken" : "no_devices");
    return one;
  }

  async device(name) {
    if (!name) return "";
    const devices = await this.all.xcode.devices();
    const plain = name.toLowerCase();
    const one = devices.find(({ id }) => id.toLowerCase() === plain) || devices.find((each) => each.name.toLowerCase() === plain);
    if (!one) throw new Wrong(`There is no simulator ${JSON.stringify(flat(name, 80))}. There are:\n${devices.slice(0, 30).map((each) => `- ${each.name} (iOS ${each.system})`).join("\n")}`);
    return one.id;
  }

  build(command, folder, id, gone) {
    return new Promise((resolve) => {
      const [program, ...args] = this.all.xcode.buildCommand(command);
      const child = spawn(program, args, { cwd: folder, env: { ...childEnv(process.env, { SIMULATOR_ID: id }), DEVELOPER_DIR: this.all.xcode.find() }, stdio: ["ignore", "pipe", "pipe"], detached: true });
      let output = "";
      const hear = (part) => { output = (output + part).slice(-512 * 1024); };
      child.stdout.setEncoding("utf8").on("data", hear);
      child.stderr.setEncoding("utf8").on("data", hear);
      const stop = () => killTree(child.pid);
      gone.addEventListener("abort", stop, { once: true });
      const done = (code) => {
        gone.removeEventListener("abort", stop);
        resolve({ code, output });
      };
      child.on("error", (error) => { hear(error.message); done(-1); });
      child.on("close", done);
    });
  }

  /** Whether that can run here at all. A build for a real iPhone installs without a word and then does not start. */
  async about(file) {
    const { code, stdout } = await execute("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(file, "Info.plist")], { env: childEnv() });
    let info = {};
    if (code === 0) try { info = JSON.parse(stdout); } catch { /* an icon in it that JSON does not know */ }
    if (!info.CFBundleIdentifier) {
      const read = await execute("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", path.join(file, "Info.plist")], { env: childEnv() });
      if (read.code !== 0) throw new Wrong(`There is no app at ${file}.`);
      info = { CFBundleIdentifier: read.stdout.trim() };
    }
    const { CFBundleIdentifier: id, CFBundleDisplayName: shown, CFBundleName: name, CFBundleSupportedPlatforms: platforms } = info;
    if (Array.isArray(platforms) && !platforms.includes("iPhoneSimulator")) throw new Wrong(`This app was built for ${platforms.join(", ")}, not for the simulator. Build it with -sdk iphonesimulator or a simulator as its destination.`);
    return { id, name: flat(shown || name || path.basename(file, ".app"), 60) };
  }

  async begin(stage, { id, name, device }) {
    // In the device's own folder: a path such as /tmp or /var is one of the device to simctl, and what the app writes would never arrive in the file of that name here.
    const { data } = (await this.all.xcode.devices()).find((one) => one.id === device) || {};
    const dir = data ? path.join(data, "tmp") : privateDir(path.join(this.dir, "logs"));
    // Two files: each stream begins at the start of its own, and in one they would write over each other.
    const logs = ["out", "err"].map((kind) => ({ file: path.join(dir, `consens-${device}.${kind}`), read: 0 }));
    for (const { file } of logs) fs.writeFileSync(file, "", { mode: 0o600 });
    const env = { SIMCTL_CHILD_NSUnbufferedIO: "YES", SIMCTL_CHILD_OS_ACTIVITY_DT_MODE: "enable" };
    const began = Date.now();
    const { code, stdout, stderr } = await this.all.xcode.simctl(["launch", "--terminate-running-process", `--stdout=${logs[0].file}`, `--stderr=${logs[1].file}`, device, id], 60_000, { env });
    if (code !== 0) throw new Wrong(`The app did not start.\n${lastLines(stderr, 12, 1500)}`);
    stage.app = { id, name: name || id.split(".").at(-1), device, pid: Number(/: (\d+)\s*$/.exec(stdout)?.[1]) || 0, logs, began, over: false };
    stage.tell();
  }

  /** Waits until something stands on the screen of an app that has just begun. */
  async comes(stage, gone) {
    const until = Date.now() + COMES_UP;
    while (Date.now() < until && !gone.aborted && stage.on && (!stage.app.pid || lives(stage.app.pid))) {
      const read = await stage.read();
      // Until it is there, what is read is the home screen.
      if ((!read?.pid || !stage.app.pid || read.pid === stage.app.pid) && read?.parts?.some((part) => part.depth > 0)) break;
      await pause(300);
    }
    await this.settle(stage, gone);
  }

  // --- Its steps ---------------------------------------------------------------------------------

  async use(run, seat, stage, steps, said, gone) {
    const before = stage.on;
    const { name } = before ? stage.device : await this.free(stage);
    await this.leave(run, seat, `xcrun simctl boot "${name}"`, gone, USE);
    await stage.start();
    this.works(seat, stage);
    if (!steps.length) return;
    await stage.calm(gone);
    const places = steps.some(({ x, ref }) => ref || Number.isFinite(x));
    if (places && (!before || stage.touched)) {
      said.push(before ? "The person used the simulator themselves since you last looked, so none of the steps was done. This is how it looks now." : "The simulator was not running, so none of the steps was done. This is how it looks now.");
      return;
    }
    let done = 0;
    try {
      for (const step of steps) {
        if (gone.aborted) return;
        await stage.calm(gone);
        await this.step(stage, step, gone);
        done += 1;
      }
      said.push(steps.length > 1 ? `All ${steps.length} steps done.` : "Done.");
    } catch (error) {
      if (!(error instanceof Wrong)) throw error;
      said.push(`${done} of ${steps.length} steps done. Step ${done + 1} (${steps[done].do}) did not work: ${error.message}`);
    }
    await this.settle(stage, gone);
  }

  /** Where a step means, on the upright screen. */
  spot(stage, { ref, x, y }) {
    if (ref) {
      const part = stage.parts?.get(String(ref).replace(/^\[|\]$/g, ""));
      if (!part) throw new Wrong(`there is no ${flat(ref, 20)} in the last look.`);
      return part.middle;
    }
    const { picture } = stage;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Wrong("it needs `ref`, or `x` and `y`.");
    if (!picture) throw new Wrong("the device was turned since the last picture. Look first, or name a `ref`.");
    if (x < 0 || y < 0 || x > picture.w || y > picture.h) throw new Wrong("this place is not in the picture.");
    return stage.upright(x / picture.w, y / picture.h);
  }

  async step(stage, step, gone) {
    const { do: what, seconds } = step;
    const { device, helper } = stage;
    const { xcode } = this.all;
    const time = (usual, most = 10) => Math.min(most, Math.max(0, Number.isFinite(seconds) ? seconds : usual)) * 1000;
    const simctl = async (...args) => {
      const { code, stderr } = await xcode.simctl(args);
      if (code !== 0) throw new Wrong(lastLines(stderr, 4, 500) || "the simulator refused it.");
    };
    if (!helper?.alive) throw new NoSimulator("shut_down");
    const touch = (places, down) => {
      helper.send({ t: "touch", x: places[0][0], y: places[0][1], ...(places[1] ? { x2: places[1][0], y2: places[1][1] } : {}), down });
      stage.finger(places, down);
    };
    const draw = async (at, length) => {
      const parts = Math.max(6, Math.round(length / 16));
      for (let i = 0; i <= parts; i += 1) {
        touch(at(i / parts), true);
        await pause(length / parts);
      }
      // A finger that stops before it leaves gives no momentum, so the place where a list ends is known.
      if (length >= 250) await pause(60);
      touch(at(1), false);
    };
    if (what === "tap") {
      const place = this.spot(stage, step);
      touch([place], true);
      await pause(Math.max(60, time(0.06)));
      touch([place], false);
    } else if (what === "swipe") {
      const from = this.spot(stage, step);
      const to = this.spot(stage, { x: step.to_x, y: step.to_y });
      await draw((part) => [from.map((one, axis) => one + (to[axis] - one) * part)], Math.max(80, time(0.3)));
    } else if (what === "pinch") {
      const middle = this.spot(stage, step);
      if (!(step.scale > 0)) throw new Wrong("it needs `scale`.");
      const [near, far] = [0.08, Math.min(0.4, 0.08 * Math.max(step.scale, 1 / step.scale))];
      const [first, last] = step.scale > 1 ? [near, far] : [far, near];
      const shape = stage.size.w / stage.size.h;
      await draw((part) => [-1, 1].map((side) => [middle[0], middle[1] + side * (first + (last - first) * part) * shape].map((one) => Math.min(1, Math.max(0, one)))), Math.max(200, time(0.4)));
    } else if (what === "type") {
      if (typeof step.text !== "string" || !step.text) throw new Wrong("it needs `text`.");
      if (step.ref || Number.isFinite(step.x)) {
        await this.step(stage, { do: "tap", ref: step.ref, x: step.x, y: step.y }, gone);
        await pause(500);
      }
      await stage.type(step.text);
    } else if (what === "key") {
      const keys = chord(step.key);
      if (!keys) throw new Wrong(`there is no key ${JSON.stringify(flat(step.key, 40))}.`);
      await stage.strokes(keys);
    } else if (what === "home") helper.send({ t: "press", button: "home" });
    else if (what === "rotate" || what === "upright") {
      if (!await stage.turn(what === "upright" ? 1 : step.side === "right" ? "right" : "left")) throw new Wrong("the simulator did not turn.");
      stage.picture = null;
      await pause(700);
    } else if (what === "appearance") {
      if (!["light", "dark"].includes(step.look)) throw new Wrong("`look` is light or dark.");
      await stage.shade(step.look === "dark");
    } else if (what === "text_size") await simctl("ui", device.id, "content_size", SIZES.includes(step.size) ? step.size : "large");
    else if (what === "open") {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(step.address || "") || /^file:/i.test(step.address)) throw new Wrong("`address` needs its scheme, such as https:// or that of the app.");
      await simctl("openurl", device.id, step.address);
      // It says so long before anything of it stands on the screen.
      await pause(1800);
    } else if (what === "restart") {
      if (!stage.app) throw new Wrong(`no app was started with \`${RUN}\`.`);
      await this.begin(stage, stage.app);
      await this.comes(stage, gone);
    } else if (what === "wait") await pause(time(1));
    await pause(150);
  }

  /** Until nothing moves any more, or for a moment: something may move for ever. */
  async settle(stage, gone) {
    const until = Date.now() + RESTS;
    let before = null;
    while (Date.now() < until && !gone.aborted && stage.on) {
      await pause(180);
      const now = await stage.still(240, 0.5);
      if (!now || (before && now.data.equals(before))) return;
      before = now.data;
    }
  }

  // --- What the AI hears ----------------------------------------------------------------------------

  async see(run, seat, stage, said) {
    const crash = await this.crashed(stage);
    const [picture, read] = await Promise.all([stage.still(LONGEST, 0.75), stage.read()]);
    if (!picture) throw new NoSimulator("shut_down");
    if (stage.touched && !said.some((one) => one.startsWith("The person used"))) said.push("The person used the simulator themselves since you last looked.");
    stage.touched = false;
    stage.picture = { w: picture.w, h: picture.h };
    const sharp = seat.pictures < MOST_PICTURES ? await stage.still(SHARP, 0.8) : null;
    const file = sharp && this.keep(run, seat, stage, sharp);
    const { app } = stage;
    if (crash) said.push(crash);
    const lines = this.parts(stage, read);
    const wrote = app && this.wrote(app);
    const points = picture.w / (stage.size[picture.w > picture.h === stage.size.w > stage.size.h ? "w" : "h"] / stage.shape.scale);
    return {
      text: [
        ...said, `Picture: ${picture.w}×${picture.h}, ${points.toFixed(2)} pixels for each point${stage.dark ? ", dark" : ""}.`,
        wrote && `The app wrote since the last look:\n${wrote}`,
        lines.length ? `On the screen${flat(read.app, 60) ? ` of ${flat(read.app, 60)}` : ""}:\n${lines.join("\n")}` : "Nothing on the screen can be read as text.",
      ].filter(Boolean).join("\n\n"),
      picture: picture.data.toString("base64"), file, failed: Boolean(crash),
    };
  }

  /** The elements with their marks. Those of the system's own bar tell nothing about the app. */
  parts(stage, read) {
    stage.parts = new Map();
    if (!read?.parts?.length || !read.w) return [];
    const { picture, size } = stage;
    // The elements stand as the app does. One that does not turn stays upright while the device lies on its side.
    const lies = read.w > read.h !== size.w > size.h;
    const lines = [];
    let chars = 0;
    for (const part of read.parts) {
      if (part.depth === 0 && part.y + part.h <= 60) continue;
      const at = (x, y) => (lies ? stage.upright(x / read.w, y / read.h) : [x / read.w, y / read.h]);
      const middle = at(Math.min(read.w, Math.max(0, part.x + part.w / 2)), Math.min(read.h, Math.max(0, part.y + part.h / 2)));
      const [x, y] = this.shown(stage, middle);
      const ref = `e${stage.parts.size + 1}`;
      const name = flat(part.label || part.value || part.id, 200);
      const line = `${"  ".repeat(Math.min(6, Math.max(0, part.depth - 1)))}- ${part.role || "Element"}${name ? ` ${JSON.stringify(name)}` : ""} [${ref}]${part.label && part.value ? ` = ${JSON.stringify(flat(part.value, 200))}` : ""}${part.id && part.id !== name ? ` #${flat(part.id, 60)}` : ""}${part.off ? " (off)" : ""} at ${Math.round(x * picture.w)},${Math.round(y * picture.h)}`;
      chars += line.length + 1;
      if (chars > PARTS_CHARS) {
        lines.push(`- and ${read.parts.length - stage.parts.size} more`);
        break;
      }
      stage.parts.set(ref, { name, middle });
      lines.push(line);
    }
    return lines;
  }

  /** A place of the upright screen in the picture, the way back from `upright`. */
  shown(stage, [x, y]) {
    const turns = { 1: [x, y], 3: [y, 1 - x], 2: [1 - x, 1 - y], 4: [1 - y, x] };
    return turns[stage.side];
  }

  wrote(app) {
    const text = app.logs.map((log) => {
      const { text: said, size } = tail(log.file, log.read);
      log.read = size;
      return said.trimEnd();
    }).filter(Boolean).join("\n");
    // The system's own libraries say much there, each with their name in brackets behind that of the app.
    const lines = text.split("\n").filter((line) => line.trim() && !/^objc\[\d+\]: Class \S+ is implemented in both/.test(line) && !/\] (?:void \* _Nullable NSMapGet|Lexicon creation|\[(?:XPCErrors|UIKB|UIKit|RBS|FBS|BKS|API|Snapshotting|PointerUI|Keyboard|Text|Foundation|connection|CoreAnalytics)\w*\])/i.test(line));
    return lastLines(lines.join("\n"), LOG_LINES, LOG_CHARS);
  }

  /** Says once that the app has ended, and why. */
  async crashed(stage) {
    const { app } = stage;
    if (!app?.pid || app.over || lives(app.pid)) return "";
    app.over = true;
    for (const until = Date.now() + REPORT; Date.now() < until; await pause(400)) {
      const report = this.report(app);
      if (report) return `${app.name} crashed.\n${report}`;
      // Whoever swipes an app away ends it without a report.
      if (stage.touched && Date.now() > until - REPORT / 2) break;
    }
    return `${app.name} is no longer running. There is no report of a crash.`;
  }

  report({ pid, began }) {
    try {
      const files = fs.readdirSync(this.reports).filter((name) => name.endsWith(".ips")).map((name) => path.join(this.reports, name)).filter((file) => fs.statSync(file).mtimeMs >= began);
      for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        if (new RegExp(`"pid"\\s*:\\s*${pid}\\b`).test(text)) return crashWords(text);
      }
    } catch { /* half written: the next look finds it whole */ }
    return "";
  }

  /** With the chat's files, on this computer, as the pictures of its browser (looks.mjs). */
  keep(run, seat, stage, { w: width, h: height, data }) {
    if (run.over) return null;
    const file = {
      id: randomBytes(16).toString("hex"), name: "simulator.jpg", title: stage.app?.name || stage.device.name, mime: "image/jpeg", size: data.length, status: "ready",
      created_at: new Date().toISOString(), kind: "page_view", turn_id: run.turn.id, origin: { source: "simulator" },
    };
    try {
      this.runs.store.saveFile(run.chat, file, data);
    } catch (error) {
      this.runs.store.dropFile(run.chat, file.id);
      this.runs.log("save_failed", { chat: run.chat, error: error.code || error.name });
      return null;
    }
    seat.pictures += 1;
    return { id: file.id, width, height };
  }

  /** The answer is over. The simulator stays for the next one, except for that of a helper. */
  end(run) {
    if (!run.simulator) return;
    const stage = this.all.of(run.chat);
    if (stage.run !== run) return;
    stage.run = null;
    if (run.parent) this.all.forget(run.chat).catch(() => {});
    else stage.rests();
  }
}
