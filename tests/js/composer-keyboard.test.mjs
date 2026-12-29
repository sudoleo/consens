import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// keyboard.json is shared with the Swift tests (ios/ConsensKit): the detail
// the app makes there is the one the page is given here.
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..",
  "ios", "ConsensKit", "Tests", "ConsensKitTests", "Fixtures", "bridge");
const fixture = name => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
const keyboard = fixture("keyboard");
const [comes, goes] = keyboard.motions;

const LAYOUT = { width: 402, height: 874 };
const THREAD = `
  <main class="container">
    <div class="input-section" style="position: fixed">
      <div class="chat-input-container"><textarea id="questionInput"></textarea></div>
    </div>
  </main>`;

// A phone: jsdom has no visual viewport, no media queries and no layout.
// `foot`: where a box fixed to the bottom ends.
function phone({ app = false, hero = false, capabilities, before, foot = LAYOUT.height } = {}) {
  let viewport = null;
  const scrolled = [];
  const setup = loadScripts(["static/js/native-bridge.js", "static/js/composer-keyboard.js"], {
    body: hero ? THREAD.replace(' style="position: fixed"', "") : THREAD,
    before: window => {
      viewport = Object.assign(new window.EventTarget(), {
        width: LAYOUT.width, height: LAYOUT.height, offsetTop: 0, scale: 1,
      });
      Object.defineProperty(viewport, "pageTop", { get: () => window.scrollY + viewport.offsetTop });
      window.visualViewport = viewport;
      window.matchMedia = () => ({ matches: true, addEventListener() {} });
      Object.defineProperty(window.document.documentElement, "clientHeight", { value: LAYOUT.height });
      Object.defineProperty(window, "innerHeight", { value: LAYOUT.height });
      const rect = window.Element.prototype.getBoundingClientRect;
      window.Element.prototype.getBoundingClientRect = function () {
        return this.className === "keyboard-foot" ? new window.DOMRect(0, foot, 0, 0) : rect.call(this);
      };
      window.scrollTo = (x, y) => scrolled.push(y);
      // Frames come one after another, as in a browser, not at once.
      window.requestAnimationFrame = fn => window.setTimeout(() => fn(window.performance.now()), 16);
      if (hero) window.document.body.classList.add("is-hero");
      before?.(window);
      if (app) {
        const manifest = fixture("manifest");
        window.consensNative = { ...manifest, capabilities: capabilities || manifest.capabilities };
        window.webkit = { messageHandlers: { consens: { postMessage: vi.fn(async () => ({ ok: true })) } } };
      }
    },
  });
  const { window } = setup;
  const tell = detail => window.dispatchEvent(new window.CustomEvent(keyboard.event, { detail }));
  const section = () => window.document.querySelector(".input-section");
  const body = window.document.body;
  const settle = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  return { ...setup, viewport, tell, section, body, settle, scrolled };
}

// A long answer with a controllable Web Animation, including the
// interval between a keyboard notification and the first paint.
function longThread() {
  const app = phone({ app: true });
  const { window, document } = app;
  const column = document.querySelector(".container");
  const answer = document.createElement("section");
  answer.className = "agent-answer";
  column.append(answer);
  column.getBoundingClientRect = () => ({ bottom: 1200 });
  answer.getClientRects = () => [{}];
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 3000, configurable: true });
  window.scrollY = 500;
  window.scrollTo = vi.fn((_, next) => { window.scrollY = next; });
  const animations = [];
  window.Element.prototype.animate = function (frames, timing) {
    const animation = {
      element: this, frames, timing, cancel: vi.fn(), progress: 0,
      effect: { getComputedTiming: () => ({ progress: animation.progress }) },
    };
    animations.push(animation);
    return animation;
  };
  return { ...app, answer, animations };
}

describe("composer keyboard in Safari", () => {
  it("drops the predicted keyboard lift as soon as the reader zooms", () => {
    const { window, viewport, section, body, document } = phone();
    window.innerWidth = LAYOUT.width;
    window.localStorage.setItem("consensio.keyboardLift.v1", JSON.stringify({ portrait: 328 }));
    const field = document.getElementById("questionInput");
    field.focus();
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("328px");
    Object.assign(viewport, { scale: 2, height: LAYOUT.height / 2, offsetTop: 140 });
    window.App.composerKeyboard.sync();
    expect(body.classList.contains("keyboard-open")).toBe(false);
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    expect(body.style.getPropertyValue("--keyboard-inset")).toBe("0px");
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("");
    expect(document.activeElement).toBe(field);
    expect(viewport.scale).toBe(2);
    // At a smaller zoom the lost height alone would still allow prediction.
    field.blur();
    Object.assign(viewport, { scale: 1.05, height: LAYOUT.height / 1.05 });
    field.focus();
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("");
    window.close();
  });

  it("lifts the composer by what the keyboard covers and says it on <body>", async () => {
    const { window, viewport, section, body, settle } = phone();
    window.document.getElementById("questionInput").focus();
    viewport.height = LAYOUT.height - 328;
    viewport.dispatchEvent(new window.Event("resize"));
    await settle(40);
    expect(body.classList.contains("keyboard-open")).toBe(true);
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("328px");
    expect(body.style.getPropertyValue("--keyboard-inset")).toBe("328px");

    window.document.getElementById("questionInput").blur();
    viewport.height = LAYOUT.height;
    viewport.dispatchEvent(new window.Event("resize"));
    await settle(40);
    expect(body.classList.contains("keyboard-open")).toBe(false);
    expect(body.style.getPropertyValue("--keyboard-inset")).toBe("0px");
  });

  it("stands on the keyboard with Safari's address bar slid away", async () => {
    const { window, viewport, section, settle } = phone({ foot: LAYOUT.height + 40 });
    window.document.getElementById("questionInput").focus();
    viewport.height = LAYOUT.height - 328;
    viewport.dispatchEvent(new window.Event("resize"));
    await settle(40);
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("368px");
  });

  it("lays ground on the page where Safari paints nothing fixed", async () => {
    const { window, viewport, body, settle } = phone();
    const ground = () => window.document.querySelector(".container > .keyboard-ground:not([hidden])");
    body.getBoundingClientRect = () => new window.DOMRect(0, -window.scrollY, LAYOUT.width, 3000);
    window.scrollY = 500;
    window.document.getElementById("questionInput").focus();
    expect(ground()).toBeNull();
    Object.assign(viewport, { height: 546, offsetTop: 328 });
    viewport.dispatchEvent(new window.Event("resize"));
    await settle(40);
    // From behind the field to under the keyboard, on the page: 500 + 874 - 40, less the scroll.
    expect([ground().style.top, ground().style.height]).toEqual(["834px", "874px"]);

    // It ends with the page, which must not grow by it.
    window.scrollY = 2126;
    window.dispatchEvent(new window.Event("scroll"));
    await settle(40);
    expect(ground().style.height).toBe("40px");

    window.document.getElementById("questionInput").blur();
    await settle(10);
    expect(ground()).toBeNull();
  });

  it("does not listen for the app's word", async () => {
    const { tell, body, settle } = phone();
    tell(comes.detail);
    await settle(40);
    expect(body.classList.contains("keyboard-open")).toBe(false);
  });
});

describe("composer keyboard in the iPhone app", () => {
  it("lifts the project editor without moving the updates for the chat underneath", async () => {
    const { document, body, window, tell, settle, scrolled } = phone({ app: true });
    body.classList.add("is-project-view", "is-watch-view", "is-project-laid");
    const field = document.getElementById("questionInput");
    window.scrollY = 350;
    field.focus();
    expect(field.classList.contains("project-field-lifting")).toBe(true);
    tell(comes);
    await settle(55);
    expect(field.classList.contains("project-field-lifting")).toBe(false);
    field.blur();
    tell(goes);
    expect(scrolled).toEqual([]);
    body.classList.remove("is-project-view", "is-watch-view", "is-project-laid");
    field.focus();
    expect(field.classList.contains("project-field-lifting")).toBe(false);
  });

  it("moves with the keyboard as soon as the app says where it goes, in its time", async () => {
    const { tell, section, body, settle } = phone({ app: true });
    tell(comes.detail);
    expect(body.classList.contains("keyboard-open")).toBe(true);
    expect(body.classList.contains("keyboard-moving")).toBe(true);
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe(`${comes.detail.height}px`);
    expect(body.style.getPropertyValue("--keyboard-inset")).toBe(`${comes.detail.height}px`);
    expect(body.style.getPropertyValue("--dur-keyboard")).toBe(`${comes.detail.duration}ms`);
    expect(body.style.getPropertyValue("--ease-keyboard")).toBe(comes.detail.easing);
    // The thread gets room to scroll its end above the keyboard.
    expect(body.classList.contains("keyboard-room")).toBe(true);
    expect(body.style.getPropertyValue("--keyboard-room")).toBe(`${comes.detail.height}px`);
    await settle(comes.detail.duration + 60);
    expect(body.classList.contains("keyboard-moving")).toBe(false);

    tell(goes.detail);
    expect(body.classList.contains("keyboard-open")).toBe(false);
    expect(body.style.getPropertyValue("--keyboard-inset")).toBe("0px");
    await settle(goes.detail.duration + 60);
    expect(body.classList.contains("keyboard-room")).toBe(false);
  });

  it("discards a suspended ride and resumes at the last edge without replay", () => {
    const { window, document, tell, section, body } = phone({ app: true });
    const cancelled = [];
    section().getAnimations = () => ["bottom", "transform", "height"].map(transitionProperty => ({
      transitionProperty, cancel: () => cancelled.push(transitionProperty),
    }));
    const visibility = hidden => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      document.dispatchEvent(new window.Event("visibilitychange"));
    };
    tell(comes.detail);
    visibility(true);
    expect(cancelled).toEqual(["bottom", "transform"]);
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    tell(goes.detail);
    tell({ ...comes.detail, height: 312 });
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe(comes.detail.height + "px");
    visibility(false);
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("312px");
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    visibility(true);
    tell(goes.detail);
    visibility(false);
    expect(body.classList.contains("keyboard-open")).toBe(false);
    expect(body.classList.contains("keyboard-room")).toBe(false);
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    tell(comes.detail);
    expect(body.classList.contains("keyboard-moving")).toBe(true);
  });

  it("reverses from the visible line and gives control to a drag immediately", () => {
    const { window, tell, body, section, answer, animations } = longThread();
    tell(comes.detail);
    expect(window.scrollY).toBe(828);
    expect(animations).toHaveLength(1);
    expect(animations[0].element).toBe(answer);
    expect(animations[0].timing).toEqual({ duration: comes.detail.duration, easing: comes.detail.easing });
    expect(animations[0].frames[0].translate).toBe("0 328px");
    animations[0].progress = .25;
    tell(goes.detail);
    expect(animations[0].cancel).toHaveBeenCalledOnce();
    expect(window.scrollY).toBe(500);
    expect(animations[1].frames[0].translate).toBe("0 -82px");
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("");
    tell({ ...comes.detail, height: 200, duration: 0 });
    expect(animations[1].cancel).toHaveBeenCalledOnce();
    expect(animations).toHaveLength(2);
    expect(window.scrollY).toBe(700);
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    tell({ ...goes.detail, duration: 0 });
    expect(window.scrollY).toBe(500);
  });

  it("only returns the part of the lift that the finger has not covered", () => {
    const { window, tell, section, animations } = longThread();
    section().style.setProperty("--dock-safe", "34px");
    tell({ ...comes.detail, duration: 0 });
    expect(window.scrollY).toBe(794);
    expect(window.App.composerKeyboard.room()).toBe(294);
    window.scrollY -= 200;
    tell(goes.detail);
    expect(window.scrollY).toBe(500);
    expect(animations[0].frames[0].translate).toBe("0 -94px");
  });

  it("keeps the text under the finger when selecting it takes the keyboard away", () => {
    const { window, document, tell, answer, body, animations } = longThread();
    tell({ ...comes.detail, duration: 0 });
    const top = window.scrollY;
    expect(top).toBeGreaterThan(500);
    answer.textContent = "A word to hold.";
    document.getSelection().selectAllChildren(answer);
    tell(goes.detail);
    expect(window.scrollY).toBe(top);
    expect(animations).toHaveLength(0);
    expect(body.classList.contains("keyboard-open")).toBe(false);
  });

  it("does not flash a full lift when dismissal precedes the first frame", () => {
    const { window, tell, animations } = longThread();
    tell(comes.detail);
    tell(goes.detail);
    expect(animations[0].cancel).toHaveBeenCalledOnce();
    expect(animations).toHaveLength(1);
    expect(window.scrollY).toBe(500);
  });

  it("honours reduced motion and leaves a short conversation still", () => {
    const { window, tell, animations, document } = longThread();
    window.App.motion = { reduced: () => true };
    tell(comes.detail);
    expect(window.scrollY).toBe(828);
    tell(goes.detail);
    expect(window.scrollY).toBe(500);
    window.App.motion.reduced = () => false;
    document.querySelector(".container").getBoundingClientRect = () => ({ bottom: 300 });
    tell(comes.detail);
    tell(goes.detail);
    expect(window.scrollTo).toHaveBeenCalledTimes(2);
    expect(animations).toHaveLength(0);
  });

  it("clears new native lines only when the last answer was in view", () => {
    const { window, document, tell, section } = phone({ app: true });
    document.documentElement.classList.add("native-chat");
    const { resizeTarget } = window.App.composerKeyboard;
    tell({ ...comes.detail, height: 328, duration: 0 });
    let end = 487;
    Object.defineProperty(window, "scrollY", { value: 1100 });
    document.querySelector(".container").getBoundingClientRect = () => ({ bottom: end });
    section().getBoundingClientRect = () => ({ bottom: 546 });
    const field = document.querySelector(".chat-input-container");
    field.getBoundingClientRect = () => ({ top: 465 });
    expect(resizeTarget(22)).toBe(1122);
    end = 474;
    expect(resizeTarget(22)).toBe(1109);
    end = 620;
    expect(resizeTarget(22)).toBeNull();
    end = 465;
    field.getBoundingClientRect = () => ({ top: 487 });
    expect(resizeTarget(-22)).toBe(1078);
    document.documentElement.classList.remove("native-chat");
    expect(resizeTarget(-22)).toBeNull();
    window.close();
  });

  it("starts a chat jump at the line on screen and releases the keyboard offset", () => {
    const { window, tell, animations } = longThread();
    tell(comes.detail);
    animations[0].progress = .5;
    window.App.composerKeyboard.anchor();
    expect(animations[0].cancel).toHaveBeenCalledOnce();
    expect(window.scrollY).toBe(664);
    tell(goes.detail);
    expect(window.scrollY).toBe(664);
    expect(animations).toHaveLength(1);
  });

  it("returns a short follow-up to the real end when the keyboard goes", () => {
    const { window, tell, body } = phone({ app: true });
    let y = 500;
    Object.defineProperty(window, "scrollY", { get: () => y });
    Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 3000 });
    window.scrollTo = (_, next) => { y = next; };
    window.document.querySelector(".container").getBoundingClientRect = () => ({ bottom: 1200 });
    tell({ ...comes.detail, duration: 0 });
    expect(y).toBeGreaterThan(500);
    // Send: the thread jumps to its new question, below what rode up.
    window.App.composerKeyboard.anchor();
    y = 2100;
    tell({ ...goes.detail, duration: 0 });
    expect(y).toBe(3000 - LAYOUT.height - comes.detail.height);
    expect(body.classList.contains("keyboard-room")).toBe(false);
    window.close();
  });

  // Each read of the layout after a write lays the whole chat out again: in
  // one of 4,400 elements 8ms each, before the thread's first frame.
  it.each([["up", [comes]], ["down", [comes, goes]]])("reads the page, writes once and reads once more on the way %s", (way, moves) => {
    const { window, document, tell, body, section } = longThread();
    const log = [];
    const note = what => { if (log.at(-1) !== what) log.push(what); };
    const reads = (object, name) => {
      const own = object[name];
      object[name] = function (...args) { note("read"); return own.apply(this, args); };
    };
    for (const element of [document.querySelector(".container"), section(), document.querySelector(".chat-input-container")]) {
      reads(element, "getBoundingClientRect");
    }
    reads(window, "getComputedStyle");
    let y = window.scrollY;
    Object.defineProperty(window, "scrollY", { get: () => { note("read"); return y; }, set: next => { y = next; } });
    const page = document.documentElement;
    Object.defineProperty(page, "scrollHeight", { get: () => { note("read"); return 3000; } });
    // The floor under the newest question (chat-scroll.js) and the room
    // change between the same two layouts: a page laid out with only one of
    // them is shorter, and the browser would clamp the offset.
    const floors = [];
    window.App.chatScroll = {
      changed: () => note("read"),
      fitFloor: () => { note("read"); floors.push(window.App.composerKeyboard.room()); note("write"); },
    };
    for (const style of [body.style, section().style]) {
      const set = style.setProperty;
      style.setProperty = function (...args) { note("write"); return set.apply(this, args); };
    }
    const toggle = body.classList.toggle;
    body.classList.toggle = function (...args) { note("write"); return toggle.apply(this, args); };
    for (const move of moves) { log.length = 0; tell(move.detail); }
    expect(log).toEqual(["read", "write", "read"]);
    expect(floors).toEqual(moves.map(move => move.detail.height));
  });

  it("scrolls the drawer, not the page, for a field in it that the keyboard would cover", async () => {
    const { window, document, tell, settle } = phone({ app: true });
    const drawer = document.createElement("div");
    drawer.style.overflowY = "auto";
    drawer.innerHTML = '<div><input type="text" id="rename"></div>';
    document.body.append(drawer);
    const field = document.getElementById("rename");
    field.getBoundingClientRect = () => ({ top: 780, bottom: 820 });
    drawer.scrollBy = vi.fn();
    window.scrollBy = vi.fn();
    field.focus();
    tell(comes.detail);
    await settle(40);
    expect(drawer.scrollBy).toHaveBeenCalled();
    expect(drawer.scrollBy.mock.calls[0][0].top).toBeGreaterThan(820 - (LAYOUT.height - comes.detail.height));
    expect(window.scrollBy).not.toHaveBeenCalled();
  });

  it("keeps the open state for exactly as long as the keyboard, focus or not", async () => {
    const { window, tell, body } = phone({ app: true });
    tell(comes.detail);
    window.document.getElementById("questionInput").blur();
    await new Promise(resolve => window.setTimeout(resolve, 10));
    expect(body.classList.contains("keyboard-open")).toBe(true);
  });

  it("lets the start screen's field rise only as far as the keyboard needs", () => {
    const { tell, section, body } = phone({ app: true, hero: true });
    tell(comes.detail);
    expect(body.classList.contains("keyboard-hero-rise")).toBe(true);
    // jsdom lays nothing out: the field's bottom is 0, so it may stand down
    // to the keyboard's edge less the gap.
    expect(section().style.getPropertyValue("--keyboard-hero-room")).toBe(`${LAYOUT.height - comes.detail.height - 12}px`);
    tell(goes.detail);
    expect(body.classList.contains("keyboard-hero-rise")).toBe(false);
  });

  it("rises again when the field grows without an input event (a starter fills it)", async () => {
    const watched = new Set();
    let grew = null;
    const { document, tell, section, settle } = phone({
      app: true, hero: true,
      before: window => {
        window.ResizeObserver = class {
          constructor(callback) { grew = callback; }
          observe(element) { watched.add(element); }
          unobserve(element) { watched.delete(element); }
        };
      },
    });
    const field = document.querySelector(".chat-input-container");
    tell(comes.detail);
    expect([...watched]).toEqual([field]);
    field.getBoundingClientRect = () => ({ top: 0, bottom: 140, left: 0, right: 0, width: 0, height: 140 });
    grew([]);
    await settle(40);
    expect(section().style.getPropertyValue("--keyboard-hero-room"))
      .toBe(`${LAYOUT.height - comes.detail.height - 12 - 140}px`);
    tell(goes.detail);
    expect(watched.size).toBe(0);
  });

  it("stays on Safari's way in an app that does not tell", async () => {
    const manifest = fixture("manifest");
    const { tell, body, settle } = phone({
      app: true, capabilities: manifest.capabilities.filter(name => name !== "keyboard"),
    });
    tell(comes.detail);
    await settle(40);
    expect(body.classList.contains("keyboard-open")).toBe(false);
  });
});
