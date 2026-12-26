/**
 * The iOS simulator of a chat beside it (docs/connect.md "Der Simulator"): what
 * is said on its line (simulator-view.js), and where the chat offers it
 * (simulator-pages.js). The real device behind it is in
 * tests/e2e/test_connect_simulator_real.py.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT_ID = "1".padStart(32, "0"), CHAT = `pc_${MAC}_${CHAT_ID}`;
const settle = (ms = 0) => new Promise(done => setTimeout(done, ms));
const PHONE = { id: "PHONE", name: "iPhone 17", system: "27.2", family: "iPhone", on: true };
const PAD = { id: "PAD", name: "iPad Air", system: "26.4", family: "iPad", on: false };
const runs = (more = {}) => ({ k: "state", phase: "on", side: 1, dark: false, letters: true, hand: "", pick: "PHONE", devices: [PHONE, PAD], device: { ...PHONE, w: 400, h: 800, radius: 60, button: false }, app: { name: "Coffee" }, ...more });

let env;
afterEach(() => { env?.window.close(); env = null; });

function boot({ able = true, touch = false, film = false } = {}) {
  const state = { online: true, able, asked: [], sockets: [], files: [], notes: [] };
  env = loadScripts(["static/js/simulator-pages.js", "static/js/panel-width.js", "static/js/simulator-view.js"], {
    body: '<button id="simulatorButton" hidden></button><textarea id="composer"></textarea><header id="head"></header><div id="panel"></div>',
    before(w) {
      Object.assign(w, { TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView });
      w.matchMedia = query => ({ matches: query.includes("coarse") ? touch : query.includes("1200"), addEventListener() {} });
      for (const [name, size, lying] of [["clientWidth", 488, 888], ["clientHeight", 888, 488]]) Object.defineProperty(w.HTMLElement.prototype, name, { configurable: true, get() { return this.classList.contains("simulator-stage") ? (state.lies ? lying : size) : 0; } });
      // The screen lies from 0,0 to 400,800 of the page, or as wide when it is turned.
      w.HTMLElement.prototype.getBoundingClientRect = function () { return state.lies ? { left: 0, top: 0, right: 800, bottom: 400 } : { left: 0, top: 0, right: 400, bottom: 800 }; };
      w.createImageBitmap = async () => ({ close() {} });
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() { state.drawn = (state.drawn || 0) + 1; } });
      if (film) {
        w.EncodedVideoChunk = class { constructor(chunk) { Object.assign(this, chunk); } };
        w.VideoDecoder = class {
          static async isConfigSupported() { return { supported: true }; }
          constructor(ways) { Object.assign(this, { ways, state: "unconfigured" }); }
          configure() { this.state = "configured"; }
          decode() { this.ways.output({ displayWidth: 400, displayHeight: 800, close() {} }); }
          close() { this.state = "closed"; }
        };
      }
      w.requestAnimationFrame = run => setTimeout(run, 0);
      w.cancelAnimationFrame = id => clearTimeout(id);
      w.auth = { currentUser: { getIdToken: async () => "token" } };
      w.WebSocket = class { static OPEN = 1; constructor(url) { Object.assign(this, { url, readyState: 1, sent: [] }); state.sockets.push(this); }
        send(data) { this.sent.push(typeof data === "string" ? JSON.parse(data) : JSON.parse(new TextDecoder().decode(data.subarray(4)))); }
        close() { this.closed = true; } };
      w.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        later: { load: async () => true },
        connect: { PROVIDERS: { claude: { name: "Claude" } }, author: () => "claude", chat: id => (id === CHAT ? { device: MAC, chat: CHAT_ID } : null), deviceName: () => "Mac", systemOf: () => "mac",
          devices: () => [{ id: MAC, online: state.online, simulator: state.able }], subscribe: listener => { state.listener = listener; },
          ask: async (_device, method, path, _body, { sign }) => { state.asked.push([method, path, sign]); if (state.refuse) throw Object.assign(new Error("x"), { code: state.refuse }); return { view: "f".repeat(32) }; } },
        connectAccess: { ready: async () => true, unproven: () => "" },
        connectPanel: { enter(_from, spec) {
          const host = w.document.createElement("div");
          w.document.getElementById("head").replaceChildren(spec.head);
          w.document.getElementById("panel").replaceChildren(host);
          state.level = spec;
          return host;
        }, wake: () => true, isOpen: () => true, rest() { state.rested = true; } },
        attachments: { add: (files, from) => state.files.push([files[0].name, from]) },
        lineNotes: { pointed: note => state.notes.push(note) },
        quote: { focusComposer() {} },
      };
    },
  });
  const { window: w, document: d } = env, $ = query => d.querySelector(query);
  const line = () => state.sockets.at(-1);
  const frame = (kind, body) => {
    const bytes = new Uint8Array(5 + body.length);
    new DataView(bytes.buffer).setUint32(0, 1 + body.length);
    bytes[4] = kind;
    bytes.set(body, 5);
    return bytes;
  };
  const tell = (words, chunk = Infinity) => {
    const bytes = frame(2, new TextEncoder().encode(JSON.stringify(words)));
    for (let at = 0; at < bytes.length; at += chunk) line().onmessage({ data: bytes.slice(at, at + chunk).buffer });
  };
  const picture = async header => {
    const head = new TextEncoder().encode(JSON.stringify({ w: 400, h: 800, key: true, ...header })), body = new Uint8Array(2 + head.length + 3);
    new DataView(body.buffer).setUint16(0, head.length);
    body.set(head, 2);
    line().onmessage({ data: frame(1, body).buffer });
    await settle(5);
  };
  const open = async (first = runs()) => { w.App.simulatorView.open(CHAT); await settle(); await settle(); line()?.onopen(); if (first) tell(first); await settle(5); };
  const said = kind => line().sent.filter(one => one.k === kind);
  const pointer = (type, x, y, more = {}) => { const event = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...more }); Object.assign(event, {}); Object.defineProperty(event, "pointerId", { value: more.id || 1 }); Object.defineProperty(event, "pointerType", { value: "mouse" }); $(".simulator-screen").dispatchEvent(event); };
  const press = (key, more = {}) => { const event = new w.KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, ...more }); $(".browser-keys").dispatchEvent(event); return event; };
  const click = name => $(`[data-tool=${name}]`).click();
  return { w, d, $, state, line, tell, picture, open, said, pointer, press, click };
}

describe("the simulator beside the chat", () => {
  it("asks with a signature, says who it is and shows the device before its picture", async () => {
    const app = boot();
    await app.open(null);
    expect(app.state.asked).toEqual([["POST", `/agent/chats/${CHAT_ID}/simulator/open`, true]]);
    expect(app.line().sent[0]).toEqual({ id_token: "token", device_id: MAC, view: "f".repeat(32) });
    expect(app.$(".simulator-device").hidden).toBe(false);
    app.tell(runs(), 7);
    expect(app.$("#head").textContent).toBe("iPhone 17iOS 27.2");
    expect(app.$(".simulator-glass").textContent).toBe("Starting…");
    await app.picture({ n: 1 });
    expect(app.said("seen")).toEqual([{ k: "seen", n: 1 }]);
    expect(app.$(".simulator-glass").hidden).toBe(true);
    expect(app.said("view")[0].video).toBe(false);
  });

  it("keeps a film that began before the words about its device, and asks for a whole picture when it missed one", async () => {
    const app = boot({ film: true });
    await app.open(null);
    await app.picture({ n: 1, codec: "avc1.640020", about: "AQ==", at: 1 });
    app.tell(runs());
    await app.picture({ n: 2, key: false, at: 2 });
    expect(app.state.drawn).toBe(2);
    expect(app.$(".simulator-picture").hidden).toBe(false);
    expect(app.said("again")).toEqual([]);
    app.tell(runs({ phase: "starting" }));
    app.tell(runs());
    await app.picture({ n: 3, key: false, at: 3 });
    await app.picture({ n: 4, key: false, at: 4 });
    expect(app.said("again")).toHaveLength(1);
    expect(app.said("seen").map(({ n }) => n)).toEqual([1, 2, 3, 4]);
  });

  it("starts nothing before the user says so, and another device on their word", async () => {
    const app = boot();
    await app.open(runs({ phase: "choice", device: undefined, app: undefined, devices: [{ ...PHONE, on: false }, PAD] }));
    expect(app.said("start")).toEqual([]);
    expect(app.$("[data-tool=home]").disabled).toBe(true);
    app.$(".simulator-start").click();
    expect(app.said("start")).toEqual([{ k: "start", id: "PHONE" }]);
    app.$(".simulator-choose").click();
    expect([...app.d.querySelectorAll(".simulator-list > *")].map(node => node.textContent)).toEqual(["iOS 27.2", "iPhone 17", "iOS 26.4", "iPad Air"]);
    app.d.querySelectorAll(".simulator-option")[1].click();
    expect(app.said("start").at(-1).id).toBe("PAD");
    expect(app.$(".simulator-list").hidden).toBe(true);
  });

  it("brings a finger to where it is, also on a device that lies on its side", async () => {
    const app = boot();
    await app.open();
    app.pointer("pointerdown", 100, 200);
    app.pointer("pointermove", 200, 400);
    app.pointer("pointerup", 200, 400);
    expect(app.said("touch").map(({ x, y, down }) => [x, y, down])).toEqual([[.25, .25, true], [.5, .5, true], [.5, .5, false]]);
    app.state.lies = true;
    app.tell(runs({ side: 3 }));
    // The device's upper end lies on the left: what is left on the page is up on its screen.
    app.pointer("pointerdown", 200, 100);
    const { x, y } = app.said("touch").at(-1);
    expect([x.toFixed(3), y.toFixed(3)]).toEqual(["0.750", "0.250"]);
    app.pointer("pointerup", 200, 100);
  });

  it("says when a finger begins at an edge, and holds two across the middle with Alt", async () => {
    const app = boot();
    await app.open();
    app.pointer("pointerdown", 200, 795);
    app.pointer("pointerup", 200, 300);
    expect(app.said("touch")[0].edge).toBe("bottom");
    app.pointer("pointerdown", 100, 200, { altKey: true });
    expect(app.said("touch").at(-1)).toMatchObject({ x: .25, y: .25, x2: .75, y2: .75 });
  });

  it("writes letters, keeps the device's keys and leaves the browser its own", async () => {
    const app = boot();
    await app.open();
    expect(app.press("ä").defaultPrevented).toBe(true);
    expect(app.said("text")).toEqual([{ k: "text", text: "ä" }]);
    app.press("Escape");
    expect(app.said("key")).toEqual([{ k: "key", code: "Escape", down: true }]);
    expect(app.press("t", { ctrlKey: true, metaKey: true }).defaultPrevented).toBe(false);
    app.$(".browser-keys").dispatchEvent(new app.w.Event("blur"));
    expect(app.said("key").at(-1)).toEqual({ k: "key", code: "Escape", down: false });
    app.tell(runs({ letters: false }));
    app.press("z", { code: "KeyY" });
    expect(app.said("key").at(-1)).toEqual({ k: "key", code: "KeyY", down: true });
  });

  it("puts a part of the app into the message, the smallest one under the pointer", async () => {
    const app = boot();
    await app.open();
    app.click("point");
    expect(app.$(".project-pick").textContent).toContain("Reading the screen…");
    app.tell({ k: "parts", list: [{ role: "Group", label: "", value: "", id: "", points: [0, 0, 400, 800], box: [0, 0, 1, 1] }, { role: "Button", label: "Add a cup", value: "", id: "add", points: [100, 200, 200, 80], box: [.25, .25, .5, .1] }] });
    app.pointer("pointerdown", 200, 220);
    expect(app.said("touch")).toEqual([]);
    expect(app.$(".project-pick").textContent).toContain('"Add a cup"');
    app.$(".project-pick .is-main").click();
    expect(app.state.notes[0]).toMatchObject({ name: '"Add a cup"', project: "Coffee" });
    expect(app.state.notes[0].facts).toContain("accessibility identifier: add");
    expect(app.$(".project-pick").hidden).toBe(true);
  });

  it("puts a sharp picture into the message, and none of it on the glass", async () => {
    const app = boot();
    await app.open();
    app.click("shot");
    expect(app.said("shot")).toHaveLength(1);
    await app.picture({ shot: true });
    expect(app.state.files).toEqual([["Coffee.jpg", "simulator"]]);
    expect(app.state.drawn).toBe(undefined);
  });

  it("shows who uses it, and what is in the way of it", async () => {
    const app = boot();
    await app.open(runs({ hand: "ai" }));
    expect(app.$(".browser-works").hidden).toBe(false);
    expect(app.$(".browser-works").textContent).toBe("Claude is using the simulator");
    app.tell(runs({ phase: "trouble", code: "setup" }));
    expect(app.$(".project-say").textContent).toContain("Xcode isn’t set up yet");
    expect(app.$(".simulator-device").hidden).toBe(true);
    app.$(".project-say-action").click();
    expect(app.said("look")).toHaveLength(1);
  });

  it("keeps the last picture while the computer is away, and comes back by itself", async () => {
    const app = boot();
    await app.open();
    await app.picture({ n: 1 });
    app.line().onclose({ code: 4409 });
    expect(app.$(".project-strip").textContent).toContain("Mac isn’t reachable.");
    expect(app.$(".simulator-device").classList.contains("is-past")).toBe(true);
    const before = app.state.sockets.length;
    app.state.listener();
    await settle(10);
    expect(app.state.sockets.length).toBe(before + 1);
  });

  it("ends the line and lets go when it is closed", async () => {
    const app = boot();
    await app.open();
    app.pointer("pointerdown", 100, 200);
    const line = app.line();
    app.state.level.leave();
    expect(line.sent.at(-1)).toMatchObject({ k: "touch", down: false });
    expect(line.closed).toBe(true);
  });
});
