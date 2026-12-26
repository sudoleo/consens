/**
 * The browser of a plan's AI beside its chat (docs/connect.md "Der Browser der
 * KI"): what is said on its line (browser-view.js), and where the chat offers
 * it (browser-pages.js). The pictures and the real page behind them are in
 * tests/e2e/test_connect_browser_real.py.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT_ID = "1".padStart(32, "0"), CHAT = `pc_${MAC}_${CHAT_ID}`;
const settle = (ms = 0) => new Promise(done => setTimeout(done, ms));
const tab = (id, more = {}) => ({ id, url: `https://seite${id}.example/a`, title: `Seite ${id}`, web: true, ...more });
const stands = (tabs, more = {}) => ({ k: "state", tabs, back: false, forward: false, size: { width: 600, height: 700 }, hand: "", ...more });

let env;
afterEach(() => { env?.window.close(); env = null; });

function boot({ able = true, online = true, touch = false, docked = true, projects = [] } = {}) {
  const state = { online, able, allowed: true, listener: null, asked: [], sockets: [], left: 0, grant: null };
  env = loadScripts(["static/js/browser-pages.js", "static/js/panel-width.js", "static/js/browser-view.js"], {
    body: '<button id="browserButton" hidden></button><textarea id="composer"></textarea><div class="answer"><div id="body">Done.</div></div><header id="head"></header><div id="panel"></div>',
    before(w) {
      w.TextEncoder = TextEncoder;
      w.TextDecoder = TextDecoder;
      w.Uint8Array = Uint8Array;
      w.ArrayBuffer = ArrayBuffer;
      w.DataView = DataView;
      w.matchMedia = query => ({ matches: query.includes("coarse") ? touch : query.includes("1200") ? docked : false, addEventListener() {} });
      for (const [name, size] of [["clientWidth", 600], ["clientHeight", 700]]) Object.defineProperty(w.HTMLElement.prototype, name, { configurable: true, get() { return this.classList.contains("browser-stage") ? size : 0; } });
      w.createImageBitmap = async () => ({ close() {} });
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() { state.drawn = (state.drawn || 0) + 1; } });
      w.auth = { currentUser: { getIdToken: async () => "token" } };
      w.WebSocket = class { static OPEN = 1; constructor(url) { Object.assign(this, { url, readyState: 1, sent: [] }); state.sockets.push(this); }
        send(data) { this.sent.push(typeof data === "string" ? JSON.parse(data) : JSON.parse(new TextDecoder().decode(data.subarray(4)))); }
        close() { this.closed = true; } };
      w.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        later: { load: async name => { state.loaded = name; return true; } },
        connect: { PROVIDERS: { claude: { name: "Claude" } }, author: () => "claude", chat: id => (id === CHAT ? { device: MAC, chat: CHAT_ID } : null), deviceName: () => "Mac", systemOf: name => (/mac/i.test(name) ? "mac" : "other"),
          devices: () => [{ id: MAC, online: state.online, browser: state.able }], subscribe: listener => { state.listener = listener; },
          ask: async (device, method, path, body, { sign }) => {
            state.asked.push([method, path, sign]);
            if (state.refuse) throw Object.assign(new Error("x"), { code: state.refuse });
            return { view: "f".repeat(32) };
          } },
        connectAccess: { ready: async () => state.allowed, unproven: (_, code) => (code === "device_unknown" ? "Allow it first." : "") },
        connectProjects: { able: () => true, of: () => projects, subscribe() {} },
        connectPanel: { enter(from, spec) {
          const host = w.document.createElement("div");
          w.document.getElementById("head").replaceChildren(spec.head);
          w.document.getElementById("panel").replaceChildren(host);
          state.level = spec;
          w.document.getElementById("browserButton").focus();
          return host;
        }, wake: () => true, level: () => state.reading || "" },
        projectView: { open: (chat, id) => { state.project = id; } },
      };
    },
  });
  const { window: w, document: d } = env;
  const line = () => state.sockets.at(-1);
  const tell = (words, chunk = Infinity) => {
    const body = new TextEncoder().encode(JSON.stringify(words)), bytes = new Uint8Array(5 + body.length);
    new DataView(bytes.buffer).setUint32(0, 1 + body.length);
    bytes[4] = 2;
    bytes.set(body, 5);
    for (let at = 0; at < bytes.length; at += chunk) line().onmessage({ data: bytes.slice(at, at + chunk).buffer });
  };
  const picture = (n, more = {}) => {
    const head = new TextEncoder().encode(JSON.stringify({ w: 600, h: 700, n, ...more })), bytes = new Uint8Array(4 + 1 + 2 + head.length + 3);
    const data = new DataView(bytes.buffer);
    data.setUint32(0, bytes.length - 4);
    bytes[4] = 1;
    data.setUint16(5, head.length);
    bytes.set(head, 7);
    line().onmessage({ data: bytes.buffer });
  };
  const open = async (options = {}) => { w.App.browserView.open(CHAT, options); await settle(); await settle(); line()?.onopen(); await settle(5); };
  const said = kind => line().sent.filter(one => one.k === kind);
  const $ = query => d.querySelector(query);
  const card = () => ($(".project-say").hidden ? "" : $(".project-say").textContent), strip = () => ($(".project-strip").hidden ? "" : $(".project-strip").textContent);
  const press = (key, more = {}) => { const event = new w.KeyboardEvent("keydown", { key, code: more.code || key, bubbles: true, cancelable: true, ...more }); $(".browser-keys").dispatchEvent(event); return event; };
  return { w, d, $, state, line, tell, picture, open, said, card, strip, press, tabs: () => [...d.querySelectorAll(".browser-tab")] };
}

describe("the browser beside the chat", () => {
  it("shows its frame at once, asks with a signature and says who it is", async () => {
    const app = boot();
    app.w.App.browserView.open(CHAT);
    expect(app.$(".browser-skeleton").hidden).toBe(false);
    await settle(); await settle();
    expect(app.state.asked).toEqual([["POST", `/agent/chats/${CHAT_ID}/browser/open`, true]]);
    app.line().onopen();
    await settle(5);
    expect(app.line().url).toContain("/connect/screen");
    expect(app.line().sent[0]).toEqual({ id_token: "token", device_id: MAC, view: "f".repeat(32) });
    expect(app.said("size")[0]).toMatchObject({ w: 600, h: 700, touch: false });
  });

  it("puts messages together however they were cut, and answers each picture once it was drawn", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([tab(1, { now: true }), tab(2)]), 7);
    expect(app.tabs().map(node => node.textContent)).toEqual(["Seite 1", "Seite 2"]);
    app.picture(1);
    await settle(5);
    expect(app.said("seen")).toEqual([{ k: "seen", n: 1 }]);
    expect(app.$(".browser-page").hidden).toBe(false);
    expect(app.$(".browser-skeleton").hidden).toBe(true);
    // Two at once: the older one is not drawn, and still counted.
    app.picture(2); app.picture(3); app.picture(4);
    await settle(5);
    expect(app.said("seen").map(({ n }) => n).sort()).toEqual([1, 2, 3, 4]);
    expect(app.state.drawn).toBe(3);
  });

  it("sends keys to the page alone, with those of the browser around it left to it", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([tab(1, { now: true })]));
    let outside = 0;
    app.d.addEventListener("keydown", () => { outside += 1; });
    expect(app.press("a").defaultPrevented).toBe(true);
    app.press("Enter");
    app.press("Escape");
    app.press("Tab");
    expect(app.said("key").map(({ key, text }) => [key, text])).toEqual([["a", "a"], ["Enter", "\r"], ["Escape", undefined], ["Tab", undefined]]);
    expect(outside).toBe(0);
    for (const key of ["t", "w"]) expect(app.press(key, { ctrlKey: true, metaKey: true }).defaultPrevented).toBe(false);
    expect(app.said("key")).toHaveLength(4);
    const paste = Object.assign(new app.w.Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => "Zwei\nZeilen" } });
    app.$(".browser-keys").dispatchEvent(paste);
    expect(app.said("text")).toEqual([{ k: "text", text: "Zwei\nZeilen" }]);
    // While the page asks something, nothing goes past the question.
    app.tell(stands([tab(1, { now: true })], { dialog: { type: "confirm", message: "Wirklich?" } }));
    app.press("b");
    expect(app.said("key")).toHaveLength(4);
    expect(app.$(".browser-ask").textContent).toContain("Wirklich?");
    app.$(".browser-ask .is-main").click();
    expect(app.said("answer")).toEqual([{ k: "answer", accept: true }]);
  });

  it("says whose hand it is and gives it back, also when the panel closes", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([tab(1, { now: true })], { hand: "ai" }));
    expect(app.$(".browser-works").textContent).toBe("Claude is using the browser");
    expect(app.$(".browser-hand").hidden).toBe(true);
    app.tell(stands([tab(1, { now: true })], { hand: "person" }));
    expect(app.strip()).toBe("You have the browser. Claude waits until you hand it back.");
    app.$(".browser-hand").click();
    expect(app.said("hand")).toHaveLength(1);
    app.state.level.leave();
    expect(app.said("hand")).toHaveLength(2);
    expect(app.line().closed).toBe(true);
  });

  it("opens an address in the tab there, and in one of its own after the plus", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([]));
    expect(app.card()).toContain("Enter an address");
    const enter = text => { app.$(".browser-where").value = text; app.$(".browser-address").dispatchEvent(new app.w.Event("submit", { cancelable: true })); };
    enter("beispiel.example");
    app.tell(stands([tab(1, { now: true })]));
    app.$(".browser-plus").click();
    expect(app.tabs().at(-1).textContent).toBe("New tab");
    enter("kaffee");
    expect(app.said("go")).toEqual([{ k: "go", address: "beispiel.example" }, { k: "go", address: "kaffee", apart: true }]);
    app.tell(stands([tab(1), tab(2, { now: true })]));
    expect(app.tabs().map(node => node.textContent)).toEqual(["Seite 1", "Seite 2"]);
  });

  it("keeps the last picture once it was closed and opens the pages again", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([tab(1, { now: true })]));
    app.picture(1);
    await settle(5);
    app.tell(stands([], { past: [{ url: "https://seite1.example/a", title: "Seite 1", now: true }], code: "idle" }));
    expect(app.$(".browser-page").classList.contains("is-past")).toBe(true);
    expect(app.strip()).toContain("The browser was closed.");
    app.$(".project-strip button").click();
    expect(app.said("again")).toHaveLength(1);
    app.tell(stands([], { opening: true }));
    expect(app.$(".browser-page").classList.contains("is-past")).toBe(false);
    expect(app.strip()).toBe("");
  });

  it("comes back by itself after its line broke, and with its computer", async () => {
    const app = boot();
    await app.open();
    app.tell(stands([tab(1, { now: true })]));
    app.line().onclose({ code: 1006 });
    await settle(350);
    expect(app.state.sockets).toHaveLength(2);
    app.state.online = false;
    // A proxy on the way swallows the code, so the server says it before.
    app.line().onmessage({ data: '{"end": 4409}' });
    app.line().onclose({ code: 1006 });
    expect(app.card()).toContain("Mac isn’t reachable.");
    app.state.online = true;
    app.state.listener();
    await settle(10);
    expect(app.state.sockets).toHaveLength(3);
  });

  it("offers to allow this device where the computer does not know it", async () => {
    const app = boot();
    app.state.refuse = "device_unknown";
    await app.open();
    expect(app.card()).toContain("Allow this device on Mac once");
    expect(app.state.sockets).toHaveLength(0);
  });

  it("puts projects that were looked at among the tabs", async () => {
    const app = boot({ projects: [{ id: "1".repeat(16), title: "Shop", state: "up" }] });
    expect(app.w.App.browserView.tabs(CHAT, { id: "1".repeat(16), title: "Shop" }).textContent).toBe("Shop");
    await app.open();
    app.tell(stands([tab(1, { now: true })]));
    expect(app.tabs().map(node => node.textContent)).toEqual(["Shop", "Seite 1"]);
    app.tabs()[0].querySelector("button").click();
    expect(app.state.project).toBe("1".repeat(16));
    app.tabs()[0].querySelector(".browser-tab-close").click();
    expect(app.tabs()).toHaveLength(1);
    app.state.able = false;
    expect(app.w.App.browserView.tabs(CHAT, { id: "1".repeat(16), title: "Shop" })).toBe(null);
  });

  it("writes what a phone's keyboard says, also a word it corrects", async () => {
    const app = boot({ touch: true });
    await app.open();
    app.tell(stands([tab(1, { now: true })]));
    const keys = app.$(".browser-keys");
    keys.dispatchEvent(new app.w.Event("focus"));
    const write = value => { keys.value = value; keys.dispatchEvent(new app.w.InputEvent("input", { isComposing: true })); };
    const before = keys.value;
    write(`${before}Hal`);
    write(`${before}Hallo`);
    write(`${before}Halle`);
    expect(app.said("text").map(({ text }) => text)).toEqual(["Hal", "lo", "e"]);
    expect(app.said("key").filter(({ t }) => t === "down").map(({ key }) => key)).toEqual(["Backspace"]);
  });
});

describe("where the chat offers it", () => {
  const step = (id, more = {}) => ({ id, name: "browser", action: "show", status: "succeeded", pages: [{ url: "https://a.example/x", title: "A" }, { url: "https://b.example/", title: "B" }], ...more });

  it("opens by itself only for a page that is shown during the answer, and leaves the focus where it is", async () => {
    const app = boot(), { browserPages } = app.w.App, composer = app.$("#composer");
    // Loaded again in the middle of an answer, and an answer from before.
    browserPages.follow({ chat: CHAT, running: true, events: [step("s1")] });
    browserPages.follow({ chat: CHAT, running: false, turn: { agent_activity: [step("s1")] } });
    expect(app.state.level).toBeUndefined();
    composer.focus();
    browserPages.follow({ chat: CHAT, running: true, events: [{ id: "l1", name: "browser", action: "look", status: "succeeded" }, step("s2", { status: "running" })] });
    expect(app.state.level).toBeUndefined();
    browserPages.follow({ chat: CHAT, running: true, events: [step("s2")] });
    expect(app.state.level.kind).toBe("browser");
    expect(app.d.activeElement).toBe(composer);
  });

  it.each([[false, "And", false], [false, "", true], [true, "And", true]])("does not slide over what someone is writing where it covers the chat (docked %s, \"%s\")", async (docked, words, opened) => {
    const app = boot({ docked }), { browserPages } = app.w.App;
    Object.assign(app.$("#composer"), { value: words }).focus();
    browserPages.follow({ chat: CHAT, running: true, events: [] });
    browserPages.follow({ chat: CHAT, running: true, events: [step("s1")] });
    await settle();
    expect(Boolean(app.state.level)).toBe(opened);
  });

  it("does not take the place of a helper someone is reading", () => {
    const app = boot(), { browserPages } = app.w.App;
    app.state.reading = "helper";
    browserPages.follow({ chat: CHAT, running: true, events: [] });
    browserPages.follow({ chat: CHAT, running: true, events: [step("s1")] });
    expect(app.state.level).toBeUndefined();
  });

  it("offers nothing where the program on the computer is an older one", () => {
    const app = boot({ able: false }), { browserPages } = app.w.App;
    browserPages.follow({ chat: CHAT, running: true, events: [] });
    browserPages.follow({ chat: CHAT, running: true, events: [step("s1")] });
    browserPages.button(CHAT, "");
    expect(app.state.level).toBeUndefined();
    expect(app.$("#browserButton").hidden).toBe(true);
    expect(browserPages.opener()).toBe(null);
    app.state.able = true;
    browserPages.button(CHAT, "browser");
    expect(app.$("#browserButton").hidden).toBe(false);
    expect(app.$("#browserButton").getAttribute("aria-pressed")).toBe("true");
  });

  it("has a line under the answer that brings its pages back", async () => {
    const app = boot(), body = app.$("#body");
    app.w.App.browserPages.under(body, { plan_chat: CHAT, status: "completed", agent_activity: [step("s1")] });
    expect(app.$(".browser-lines").textContent).toBe("Aand 1 more pageOpen");
    app.$(".browser-lines button").click();
    await settle(); await settle();
    app.line().onopen();
    app.tell(stands([]));
    expect(app.said("go").map(({ address }) => address)).toEqual(["https://a.example/x", "https://b.example/"]);
    app.w.App.browserPages.under(body, null);
    expect(app.$(".browser-lines")).toBe(null);
  });
});

it("knows every notice of the computer", () => {
  const view = readFileSync("static/js/browser-view.js", "utf8"), table = view.slice(view.indexOf("const NOTICES"), view.indexOf("};", view.indexOf("const NOTICES")));
  const said = new Set([...readFileSync("connect/screen.mjs", "utf8").matchAll(/k: "notice", code: "(\w+)"/g)].map(([, code]) => code));
  expect(said.size).toBeGreaterThan(2);
  for (const code of said) expect(table).toContain(`${code}:`);
});
