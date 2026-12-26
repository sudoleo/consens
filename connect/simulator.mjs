/**
 * The iOS simulator of a chat (docs/connect.md "Der Simulator"): one device of
 * the person's Xcode, which the AI uses with its tools (simulator_tool.mjs) and
 * the person beside the chat. It is a device like any other in Xcode, so it can
 * be open in Xcode's own window at the same time.
 *
 * Its picture comes from a helper (simulator.swift, xcode.mjs), as a film where
 * the person's page can show one and as single pictures elsewhere. It gives the
 * next one only once the last ones were seen, so a slow line gets fewer of them
 * and never old ones.
 *
 * The messages to a viewer are framed as in screen.mjs: length (4 bytes), kind
 * (1 byte), content, a picture with its header in front. From a viewer it is
 * the length and JSON. Places are parts of the upright screen from 0 to 1.
 */
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { childEnv } from "./policy.mjs";
import { killTree } from "./process.mjs";
import { NoSimulator, WHY, Xcode } from "./xcode.mjs";

const [PICTURE, WORDS] = [1, 2];
const MOST_HEARD = 256 * 1024;
const MOST_SAID = 32 * 1024 * 1024;
const MOST_TEXT = 20_000;
const READY = 15_000;
/** Reading a full screen takes up to four seconds (simulator.swift). */
const ANSWER = 8000;
/** Nobody has looked at it or used it for so long. A device this program has started is shut down then: it holds a gigabyte or two. */
const KEPT = 20 * 60_000;
/** The person is at it. The AI does not put a finger in between. */
const CALM = 2500;
/** So many pictures may be on their way to a viewer, by how long they take there. */
const FLYING = { first: 4, least: 1, most: 8, slow: 600, fast: 250, lost: 20 };
/** The line of an account carries 3 GB an hour (connect_views.py HOUR_BYTES). */
const BUDGET = { most: 60e6, second: 700e3 };
const FILM = { fps: 60, bits: 6_000_000, quality: 0.7 };
/** Single pictures are ten times as large as those of a film. */
const PICTURES = { fps: 15, bits: 0, quality: 0.6, width: 640 };
const NARROWEST = 240;

/** By how many quarters to the left a device is turned that lies on this side, and the sides one after the other. */
const QUARTERS = { 1: 0, 3: 1, 2: 2, 4: 3 };
const SIDES = [1, 3, 2, 4];

const clamp = (value, least, most) => Math.min(most, Math.max(least, Number(value) || 0));
const pause = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
const message = (kind, ...parts) => {
  const head = Buffer.allocUnsafe(5);
  head.writeUInt32BE(parts.reduce((sum, one) => sum + one.length, 1), 0);
  head.writeUInt8(kind, 4);
  return Buffer.concat([head, ...parts]);
};

// --- Keys ------------------------------------------------------------------------

/** The number a keyboard has for each key, by the name a browser has for it. */
const KEYS = Object.fromEntries([
  ...[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter, index) => [`Key${letter}`, 4 + index]),
  ...[..."1234567890"].map((digit, index) => [`Digit${digit}`, 30 + index]),
  ...["Enter", "Escape", "Backspace", "Tab", "Space", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "", "Semicolon", "Quote", "Backquote", "Comma", "Period", "Slash", "CapsLock"].map((name, index) => [name, 40 + index]),
  ...Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 58 + index]),
  ["Home", 74], ["PageUp", 75], ["Delete", 76], ["End", 77], ["PageDown", 78], ["ArrowRight", 79], ["ArrowLeft", 80], ["ArrowDown", 81], ["ArrowUp", 82], ["IntlBackslash", 100],
  ["ControlLeft", 224], ["ShiftLeft", 225], ["AltLeft", 226], ["MetaLeft", 227], ["ControlRight", 228], ["ShiftRight", 229], ["AltRight", 230], ["MetaRight", 231],
].filter(([name]) => name));
const SHIFT = KEYS.ShiftLeft;
const COMMAND = KEYS.MetaLeft;
/** Where each character is on an American keyboard: `[key, with shift]`. */
const AMERICAN = new Map([
  ...[..."abcdefghijklmnopqrstuvwxyz"].flatMap((letter, index) => [[letter, [4 + index, false]], [letter.toUpperCase(), [4 + index, true]]]),
  ...[["1234567890", 30], ["\n\0\0\t -=[]\\\0;'`,./", 40]].flatMap(([row, from]) => [...row].map((one, index) => [one, [from + index, false]])),
  ...[["!@#$%^&*()", 30], ["_+{}|\0:\"~<>?", 45]].flatMap(([row, from]) => [...row].map((one, index) => [one, [from + index, true]])),
].filter(([one]) => one !== "\0"));
const NAMED = { enter: "Enter", return: "Enter", escape: "Escape", esc: "Escape", backspace: "Backspace", delete: "Delete", tab: "Tab", space: "Space", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" };
const HELD = { shift: SHIFT, cmd: COMMAND, command: COMMAND, meta: COMMAND, ctrl: KEYS.ControlLeft, control: KEYS.ControlLeft, alt: KEYS.AltLeft, option: KEYS.AltLeft };
/** What "Command+A" presses, one after the other, or null. */
export function chord(text) {
  const parts = String(text ?? "").split("+").map((part) => part.trim().toLowerCase());
  const last = parts.pop();
  const held = parts.map((part) => HELD[part]);
  const [key, shifted] = NAMED[last] ? [KEYS[NAMED[last]], false] : AMERICAN.get(last) || [];
  return key === undefined || held.includes(undefined) ? null : [...new Set([...held, ...(shifted ? [SHIFT] : [])]), key];
}

// --- The helper ---------------------------------------------------------------------

class Helper {
  /** `picture(header, data)` and `over(code)` hear what comes from it. */
  constructor(command, args, { env, picture, over }) {
    Object.assign(this, { picture, over, heard: [], size: 0, asked: new Map(), last: 0, alive: true });
    this.ready = new Promise((resolve, reject) => { this.come = resolve; this.fail = reject; });
    this.ready.catch(() => {});
    this.child = spawn(command, args, { env, stdio: ["pipe", "pipe", "ignore"] });
    this.child.stdin.on("error", () => {});
    this.child.stdout.on("data", (part) => this.take(part));
    this.child.on("error", () => this.end("no_helper"));
    this.child.on("close", () => this.end("no_helper"));
    this.late = setTimeout(() => this.end("no_boot"), READY);
  }

  take(part) {
    this.heard.push(part);
    this.size += part.length;
    for (;;) {
      if (this.size < 4) return;
      if (this.heard[0].length < 4) this.heard = [Buffer.concat(this.heard)];
      const length = this.heard[0].readUInt32BE(0);
      if (!length || length > MOST_SAID) return this.end("no_helper");
      if (this.size < 4 + length) return;
      const all = this.heard.length > 1 ? Buffer.concat(this.heard) : this.heard[0];
      const body = all.subarray(5, 4 + length);
      const rest = all.subarray(4 + length);
      this.heard = rest.length ? [rest] : [];
      this.size = rest.length;
      if (all[4] === PICTURE) {
        const head = body.readUInt16BE(0);
        const header = JSON.parse(body.subarray(2, 2 + head).toString("utf8"));
        const data = body.subarray(2 + head);
        if (header.still !== undefined) this.settle(header.still, { ...header, data });
        else this.picture(header, data);
      } else this.said(JSON.parse(body.toString("utf8")));
    }
  }

  said(words) {
    if (words.t === "ready") {
      clearTimeout(this.late);
      this.come(words);
    } else if (words.t === "end") this.end(words.code);
    else if (words.id) this.settle(words.id, words.t === "no_still" ? null : words);
  }

  settle(id, value) {
    this.asked.get(id)?.(value);
    this.asked.delete(id);
  }

  send(words) { if (this.alive) this.child.stdin.write(`${JSON.stringify(words)}\n`); }

  /** Resolves to its answer, or to null when none comes. */
  ask(words) {
    if (!this.alive) return Promise.resolve(null);
    this.last += 1;
    const id = this.last;
    return new Promise((resolve) => {
      const late = setTimeout(() => this.settle(id, null), ANSWER);
      this.asked.set(id, (value) => {
        clearTimeout(late);
        resolve(value);
      });
      this.send({ ...words, id });
    });
  }

  end(code) {
    if (!this.alive) return;
    this.alive = false;
    clearTimeout(this.late);
    this.fail(new NoSimulator(WHY[code] ? code : code === "not_booted" ? "shut_down" : "no_helper"));
    for (const id of [...this.asked.keys()]) this.settle(id, null);
    this.child.stdin.end();
    killTree(this.child.pid);
    this.over(WHY[code] ? code : code === "not_booted" ? "shut_down" : code ? "no_helper" : "");
  }
}

// --- Who looks ------------------------------------------------------------------------

/** One page of the person's that shows it. `out`: `write(bytes)` and `close()` of its line. */
class Viewer {
  constructor(stage, out) {
    Object.assign(this, { stage, out, flying: new Map(), last: 0, room: FLYING.first, wants: null, whole: false, heard: Buffer.alloc(0) });
  }

  say(words) { this.out.write(message(WORDS, Buffer.from(JSON.stringify(words)))); }

  /** Each picture of a film needs the one before. Whoever has missed one waits for the next that stands for itself. */
  show(header, data) {
    if (!this.wants) return;
    if (header.key) this.whole = this.flying.size < FLYING.lost;
    else if (this.flying.size >= FLYING.lost) this.whole = false;
    if (!this.whole) return;
    this.last += 1;
    this.flying.set(this.last, Date.now());
    this.picture({ ...header, n: this.last }, data);
  }

  picture(header, data) {
    const head = Buffer.from(JSON.stringify(header));
    const size = Buffer.allocUnsafe(2);
    size.writeUInt16BE(head.length, 0);
    this.out.write(message(PICTURE, size, head, data));
  }

  seen(number) {
    const sent = this.flying.get(number);
    if (!sent) return;
    this.flying.delete(number);
    const took = Date.now() - sent;
    if (took > FLYING.slow) this.room = Math.max(FLYING.least, this.room - 1);
    else if (took < FLYING.fast) this.room = Math.min(FLYING.most, this.room + 0.25);
    if (!this.whole && !this.flying.size) this.stage.helper?.send({ t: "again" });
  }

  get ready() { return !this.wants || !this.whole || this.flying.size < this.room; }

  take(bytes) {
    this.heard = this.heard.length ? Buffer.concat([this.heard, bytes]) : bytes;
    while (this.heard.length >= 4) {
      const size = this.heard.readUInt32BE(0);
      if (size > MOST_HEARD) return this.out.close();
      if (this.heard.length < 4 + size) return undefined;
      const text = this.heard.subarray(4, 4 + size).toString("utf8");
      this.heard = this.heard.subarray(4 + size);
      let said;
      try {
        said = JSON.parse(text);
      } catch {
        return this.out.close();
      }
      if (said && typeof said === "object") this.stage.hear(this, said);
    }
    return undefined;
  }

  end() { this.stage.leaves(this); }
}

// --- One for each chat -------------------------------------------------------------------

export class Stage {
  constructor(chat, all) {
    Object.assign(this, { chat, all, xcode: all.xcode, viewers: new Set(), device: null, shape: null, size: null, helper: null, phase: "", code: "", detail: "", devices: [], side: 1, dark: false, layout: "", app: null, run: null, working: 0, touched: false, last: 0, owed: 0, tokens: BUDGET.most, filled: Date.now(), waiting: new Set() });
    this.line = Promise.resolve();
  }

  get on() { return this.phase === "on" && this.helper?.alive === true; }

  // --- Its device -----------------------------------------------------------------------

  /** Which ones there are. Nothing is shown before the person has chosen, not even one that runs: somebody else can be at it. */
  async look() {
    if (this.phase === "starting" || this.on) return;
    try {
      this.devices = await this.xcode.devices({ fresh: true });
      if (!this.devices.length) throw new NoSimulator("no_devices");
      if (this.phase === "starting" || this.on) return;
      const one = this.devices.find(({ id }) => id === this.pick) || this.all.best(this.devices, this) || this.devices[0];
      this.pick = one.id;
      this.phase = "choice";
    } catch (error) {
      this.troubled(error);
    }
    this.tell();
  }

  /** Starts the device `id`, or the one this chat has, and shows it. */
  start(id = "") {
    if (this.starting && (!id || this.starting.id === id)) return this.starting.work;
    const before = this.starting?.work.catch(() => {});
    const mine = { id };
    mine.work = (async () => {
      await before;
      if (this.on && (!id || this.device.id === id)) return;
      this.phase = "starting";
      this.code = "";
      this.tell();
      const devices = await this.xcode.devices({ fresh: true });
      this.devices = devices;
      const wanted = id || this.device?.id;
      const device = devices.find((one) => one.id === wanted) || (id ? null : this.all.best(devices, this));
      if (!device) throw new NoSimulator(!devices.length ? "no_devices" : id ? "no_device" : "all_taken");
      this.drop();
      Object.assign(this, { device, pick: device.id, shape: null, app: this.app?.device === device.id ? this.app : null, side: 1 });
      this.tell();
      const [command, shape] = await Promise.all([this.xcode.helper(), this.xcode.shape(device), device.on ? null : this.all.boot(device.id)]);
      if (this.gone) throw new NoSimulator("shut_down");
      this.shape = shape;
      const helper = new Helper(command, [device.id, this.xcode.find()], { env: childEnv(), picture: (header, data) => this.pictured(helper, header, data), over: (code) => this.over(helper, code) });
      this.helper = helper;
      const { w, h } = await helper.ready;
      this.size = { w, h };
      this.all.used(device.id);
      Object.assign(this, { phase: "on", device: { ...device, on: true }, owed: 0 });
      // It was turned in another chat or in Xcode's window, and nobody can ask on which side it lies.
      helper.send({ t: "turn", way: 1 });
      await this.learn();
      this.want();
      this.rests();
    })().catch((error) => {
      if (this.starting === mine) this.troubled(error);
      throw error;
    }).finally(() => {
      if (this.starting === mine) this.starting = null;
      this.tell();
    });
    mine.work.catch(() => {});
    this.starting = mine;
    return mine.work;
  }

  troubled(error) {
    if (!(error instanceof NoSimulator)) this.all.log("simulator_failed", { error: error.code || error.name });
    Object.assign(this, { phase: "trouble", code: error instanceof NoSimulator ? error.code : "no_boot", detail: error.detail || "" });
  }

  /** What only the device itself knows: light or dark, and which keyboard it writes with. */
  async learn() {
    const { id } = this.device;
    const [{ stdout: look }, layout] = await Promise.all([this.xcode.simctl(["ui", id, "appearance"]), this.keyboard(id)]);
    this.dark = look.trim() === "dark";
    this.layout = layout;
  }

  async keyboard(id) {
    const file = path.join(os.homedir(), "Library/Developer/CoreSimulator/Devices", id, "data/Library/Preferences/.GlobalPreferences.plist");
    for (const name of ["AppleKeyboards", "AppleLanguages"]) {
      const { code, stdout } = await this.xcode.execute("/usr/bin/plutil", ["-extract", `${name}.0`, "raw", "-o", "-", file], { env: childEnv() });
      if (code === 0) return stdout.trim().slice(0, 2).toLowerCase();
    }
    return "";
  }

  over(helper, code) {
    if (this.helper !== helper) return;
    this.helper = null;
    if (this.phase === "on") Object.assign(this, { phase: "off", code: code || "shut_down" });
    this.xcode.listed = null;
    this.tell();
  }

  drop() {
    const { helper } = this;
    this.helper = null;
    helper?.end("");
  }

  /** The person or nobody needs it any more. */
  async stop({ shut = false } = {}) {
    clearTimeout(this.timer);
    const { device } = this;
    this.drop();
    if (this.phase === "on") Object.assign(this, { phase: "off", code: "" });
    if (device) await this.all.leave(device.id, { shut });
    this.tell();
  }

  // --- Its picture -----------------------------------------------------------------------

  attach(out) {
    const viewer = new Viewer(this, out);
    this.viewers.add(viewer);
    clearTimeout(this.timer);
    this.tell();
    this.look();
    return viewer;
  }

  leaves(viewer) {
    if (!this.viewers.delete(viewer)) return;
    // A finger that was down when the line broke would stay there.
    if (viewer.down) this.helper?.send({ t: "touch", ...viewer.down, down: false });
    for (const usage of viewer.keys || []) this.helper?.send({ t: "key", usage, down: false });
    this.want();
    this.pay();
    this.rests();
  }

  want() {
    if (!this.on) return;
    const all = [...this.viewers].filter(({ wants }) => wants);
    const video = all.every(({ wants }) => wants.video);
    const kind = video ? FILM : PICTURES;
    const width = Math.round(clamp(Math.max(0, ...all.map(({ wants }) => wants.w)), NARROWEST, Math.min(this.size.w, kind.width || Infinity)));
    const wish = JSON.stringify([all.length > 0, video, width]);
    if (wish === this.wish && this.wished === this.helper) return this.helper.send({ t: "again" });
    Object.assign(this, { wish, wished: this.helper, owed: 0 });
    for (const viewer of all) viewer.whole = false;
    return this.helper.send({ t: "want", on: all.length > 0, video, width, fps: kind.fps, bits: kind.bits, quality: kind.quality });
  }

  pictured(helper, header, data) {
    if (this.helper !== helper) return;
    for (const viewer of this.viewers) {
      viewer.show(header, data);
      this.tokens -= data.length;
    }
    this.owed += 1;
    this.pay();
  }

  /** Lets the helper go on once the quickest viewer has room again and the line has not carried too much. */
  pay() {
    if (!this.owed || !this.helper) return;
    if (this.viewers.size && ![...this.viewers].some(({ ready }) => ready)) return;
    const now = Date.now();
    this.tokens = Math.min(BUDGET.most, this.tokens + (now - this.filled) * BUDGET.second / 1000);
    this.filled = now;
    if (this.tokens < 0) {
      this.due ||= setTimeout(() => {
        this.due = null;
        this.pay();
      }, Math.max(100, -this.tokens / BUDGET.second * 1000));
      this.due.unref();
      return;
    }
    this.helper.send({ t: "seen", count: this.owed });
    this.owed = 0;
  }

  /** What stands around the picture. Soon and once, however much happens. */
  tell() {
    this.telling ||= setTimeout(() => {
      this.telling = null;
      const state = this.state();
      for (const viewer of this.viewers) viewer.say(state);
    }, 20);
    this.telling.unref?.();
  }

  state() {
    const { device, shape, size, phase, code, side, dark, app } = this;
    return {
      k: "state", phase: phase || "look", ...(code ? { code } : {}), side, dark, letters: this.layout === "en", hand: this.working ? "ai" : "", pick: this.pick || "",
      devices: this.devices.map(({ id, name, system, family, on }) => ({ id, name, system, family, on })),
      ...(device ? { device: { id: device.id, name: device.name, system: device.system, family: device.family, ...(shape && size ? { w: size.w / shape.scale, h: size.h / shape.scale, radius: shape.radius, button: shape.button } : {}) } } : {}),
      ...(app ? { app: { name: app.name } } : {}),
    };
  }

  // --- The person's hand --------------------------------------------------------------------

  hear(viewer, said) {
    if (said.k === "seen") {
      viewer.seen(said.n);
      this.pay();
      return;
    }
    if (said.k === "view") {
      viewer.wants = { w: clamp(said.w, NARROWEST, 4000), video: said.video === true };
      this.want();
      return;
    }
    if (said.k === "again") {
      viewer.whole = false;
      viewer.flying.clear();
      this.helper?.send({ t: "again" });
      this.pay();
      return;
    }
    if (said.k === "touch") {
      this.acts();
      const place = { x: clamp(said.x, 0, 1), y: clamp(said.y, 0, 1), ...(said.x2 === undefined ? {} : { x2: clamp(said.x2, 0, 1), y2: clamp(said.y2, 0, 1) }), ...(["left", "right", "top", "bottom"].includes(said.edge) ? { edge: said.edge } : {}) };
      viewer.down = said.down === true ? place : null;
      this.helper?.send({ t: "touch", ...place, down: said.down === true });
      return;
    }
    // One after the other: what is pasted takes longer than a key.
    this.line = this.line.then(() => this.does(viewer, said)).catch((error) => this.all.log("simulator_failed", { error: error.code || error.name }));
  }

  acts() {
    this.last = Date.now();
    this.touched = true;
  }

  async does(viewer, said) {
    if (said.k === "start") {
      this.start(this.devices.some(({ id }) => id === said.id) ? said.id : "").catch(() => {});
      return;
    }
    if (said.k === "look") {
      await this.look();
      return;
    }
    if (!this.on) return;
    if (said.k === "key") {
      this.acts();
      const usage = KEYS[said.code];
      if (usage === undefined) return;
      viewer.keys ||= new Set();
      viewer.keys[said.down === true ? "add" : "delete"](usage);
      this.helper.send({ t: "key", usage, down: said.down === true });
    } else if (said.k === "chord") {
      this.acts();
      const keys = (Array.isArray(said.codes) ? said.codes.slice(0, 5) : []).map((code) => KEYS[code]);
      if (keys.length && !keys.includes(undefined)) await this.strokes(keys);
    } else if (said.k === "text") {
      this.acts();
      await this.type(String(said.text ?? "").slice(0, MOST_TEXT));
    } else if (said.k === "press" && ["home", "lock", "switcher", "keyboard"].includes(said.button)) {
      this.acts();
      this.helper.send({ t: "press", button: said.button });
    } else if (said.k === "turn") {
      this.acts();
      await this.turn(said.to === "right" ? "right" : "left");
    } else if (said.k === "dark") await this.shade(said.on === true);
    else if (said.k === "stop") await this.stop({ shut: true });
    else if (said.k === "shot") {
      const one = await this.still(Infinity, 0.9);
      if (one) viewer.picture({ shot: true, w: one.w, h: one.h }, one.data);
      else viewer.say({ k: "no_shot" });
    } else if (said.k === "parts") viewer.say({ k: "parts", list: this.boxes(await this.read()) });
  }

  /** The elements on the upright screen, as parts of it. The page draws them where somebody points at one. */
  boxes(read) {
    if (!read?.parts || !read.w) return [];
    const lies = read.w > read.h !== this.size.w > this.size.h;
    const at = (x, y) => (lies ? this.upright(x / read.w, y / read.h) : [clamp(x / read.w, 0, 1), clamp(y / read.h, 0, 1)]);
    return read.parts.slice(0, 400).map(({ role, label, value, id, x, y, w, h }) => {
      const [one, two] = [at(x, y), at(x + w, y + h)];
      return { role, label, value, id, points: [x, y, w, h].map(Math.round), box: [Math.min(one[0], two[0]), Math.min(one[1], two[1]), Math.abs(two[0] - one[0]), Math.abs(two[1] - one[1])] };
    });
  }

  /** The finger of the AI, for whoever looks on. */
  finger(places, down) { for (const viewer of this.viewers) viewer.say({ k: "finger", at: places, down }); }

  // --- What both can do -----------------------------------------------------------------------

  async strokes(list) {
    for (const usage of list) this.helper?.send({ t: "key", usage, down: true });
    await pause(12);
    for (const usage of [...list].reverse()) this.helper?.send({ t: "key", usage, down: false });
    await pause(8);
  }

  /** Key by key where the device's keyboard is known, else through its clipboard: a German one has other letters in the same places. */
  async type(text) {
    if (!text || !this.on) return;
    const keys = [...text].map((one) => AMERICAN.get(one));
    if (/^[\n\t]+$/.test(text) || (this.layout === "en" && text.length <= 500 && !keys.includes(undefined))) {
      for (const [key, shift] of keys) await this.strokes([...(shift ? [SHIFT] : []), key]);
      return;
    }
    const { code } = await this.xcode.simctl(["pbcopy", this.device.id], undefined, { input: text, env: { LC_ALL: "en_US.UTF-8" } });
    if (code !== 0) throw new NoSimulator("no_helper");
    await this.strokes([COMMAND, KEYS.KeyV]);
    await pause(250);
  }

  async turn(to) {
    const now = SIDES.indexOf(this.side);
    const side = typeof to === "number" ? to : SIDES[(now + (to === "right" ? 3 : 1)) % 4];
    const { done } = await this.helper.ask({ t: "turn", way: side }) || {};
    if (done) this.side = side;
    this.tell();
    return done === true;
  }

  async shade(dark) {
    const { code } = await this.xcode.simctl(["ui", this.device.id, "appearance", dark ? "dark" : "light"]);
    if (code === 0) this.dark = dark;
    this.tell();
  }

  /** A picture for the AI and for the chat, turned as the person sees it. */
  still(longest, quality = 0.8) { return this.helper?.ask({ t: "still", longest: Number.isFinite(longest) ? longest : 10_000, quality, turned: QUARTERS[this.side] }) ?? null; }

  read() { return this.helper?.ask({ t: "read" }) ?? null; }

  /** A place in that picture, as a part of it, on the upright screen. */
  upright(x, y) {
    return [[x, y], [1 - y, x], [1 - x, 1 - y], [y, 1 - x]][QUARTERS[this.side]].map((one) => clamp(one, 0, 1));
  }

  /** Resolves when the person has let go of it. */
  async calm(gone) {
    while (!gone.aborted && this.viewers.size) {
      const left = this.last + CALM - Date.now();
      if (left <= 0) return;
      await pause(Math.min(left, 500));
    }
  }

  // --- How long it stays ------------------------------------------------------------------------

  get works() { return this.working > 0 || Boolean(this.run && !this.run.over); }

  rests() {
    clearTimeout(this.timer);
    this.unused = 0;
    if (this.viewers.size || this.works || !this.helper) return;
    this.unused = Date.now();
    this.timer = setTimeout(() => { this.stop().catch(() => {}); }, this.all.kept);
    this.timer.unref();
  }
}

export class Simulators {
  constructor({ dir, xcode, kept = KEPT, log = () => {} }) {
    Object.assign(this, { xcode: xcode || new Xcode({ dir, log }), kept, log, last: "" });
    this.stages = new Map();
    /** Those this program has started. Any other is the person's to shut down. */
    this.ours = new Set();
  }

  get there() { return this.xcode.there; }

  /** Whether somebody looks on, or an answer works with one. */
  get watched() { return [...this.stages.values()].some((stage) => stage.helper && stage.viewers.size > 0 && Date.now() - stage.last < 5 * 60_000); }

  of(chat) {
    let stage = this.stages.get(chat);
    if (!stage) {
      stage = new Stage(chat, this);
      this.stages.set(chat, stage);
      for (const old of [...this.stages.values()].filter((one) => one !== stage && !one.helper && !one.starting && !one.viewers.size && !one.works).slice(0, -20)) this.stages.delete(old.chat);
    }
    return stage;
  }

  async boot(id) { if (await this.xcode.boot(id)) this.ours.add(id); }

  used(id) { this.last = id; }

  /** The one `stage` takes when nobody has named any. */
  best(devices, stage) {
    const others = new Set([...this.stages.values()].filter((one) => one !== stage && (one.helper || one.starting)).map((one) => one.device?.id || one.pick));
    return this.xcode.best(devices, { last: this.last, taken: ({ id, on }) => others.has(id) || (on && !this.ours.has(id)) });
  }

  /** `shut`: the person wants it off, whoever has started it. */
  async leave(id, { shut = false } = {}) {
    const others = [...this.stages.values()].some((stage) => stage.device?.id === id && (stage.helper || stage.starting));
    if (!shut && (others || !this.ours.has(id))) return;
    this.ours.delete(id);
    await this.xcode.shutDown(id);
  }

  /** The chat is deleted, or this computer no longer belongs to the account. */
  async forget(chat) {
    const stage = this.stages.get(chat);
    if (!stage) return;
    this.stages.delete(chat);
    stage.gone = true;
    for (const viewer of [...stage.viewers]) viewer.out.close();
    await stage.stop();
  }

  /** The computer is short of memory: shuts down what this program has started and nobody has used for `time`. The next use starts it again. */
  async rest(time) {
    const idle = [...this.stages.values()].filter((stage) => stage.on && !stage.viewers.size && !stage.works && stage.unused && Date.now() - stage.unused >= time && this.ours.has(stage.device?.id));
    await Promise.all(idle.map((stage) => stage.stop()));
    return idle.length;
  }

  async quit() { await Promise.all([...this.stages.keys()].map((chat) => this.forget(chat))); }

  /** This program ends. What it has started ends as well, but nobody waits for that. */
  close() {
    for (const stage of this.stages.values()) {
      clearTimeout(stage.timer);
      stage.drop();
    }
    if (this.ours.size) spawn("/usr/bin/xcrun", ["simctl", "shutdown", ...this.ours], { env: this.xcode.env, stdio: "ignore", detached: true }).on("error", () => {}).unref();
    this.ours.clear();
  }
}
