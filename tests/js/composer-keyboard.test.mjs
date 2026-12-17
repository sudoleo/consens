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
function phone({ app = false, hero = false, capabilities, before } = {}) {
  let viewport = null;
  const scrolled = [];
  const setup = loadScripts(["static/js/native-bridge.js", "static/js/composer-keyboard.js"], {
    body: hero ? THREAD.replace(' style="position: fixed"', "") : THREAD,
    before: window => {
      viewport = Object.assign(new window.EventTarget(), {
        width: LAYOUT.width, height: LAYOUT.height, offsetTop: 0, scale: 1,
      });
      window.visualViewport = viewport;
      window.matchMedia = () => ({ matches: true, addEventListener() {} });
      Object.defineProperty(window.document.documentElement, "clientHeight", { value: LAYOUT.height });
      Object.defineProperty(window, "innerHeight", { value: LAYOUT.height });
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

describe("composer keyboard in Safari", () => {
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

  it("does not listen for the app's word", async () => {
    const { tell, body, settle } = phone();
    tell(comes.detail);
    await settle(40);
    expect(body.classList.contains("keyboard-open")).toBe(false);
  });
});

describe("composer keyboard in the iPhone app", () => {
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

  it("reverses an interrupted lift without scrolling past the reader's starting point", () => {
    const { window, tell, body, section } = phone({ app: true });
    let y = 500;
    Object.defineProperty(window, "scrollY", { get: () => y });
    Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 3000 });
    window.scrollTo = (_, next) => { y = next; };
    window.document.querySelector(".container").getBoundingClientRect = () => ({ bottom: 1200 });
    let step;
    window.requestAnimationFrame = fn => { step = fn; return 1; };
    window.cancelAnimationFrame = () => { step = null; };
    tell(comes.detail);
    step(window.performance.now() + 30);
    expect(y).toBeGreaterThan(500);
    expect(y).toBeLessThan(500 + comes.detail.height);
    tell({ ...goes.detail, duration: 0 });
    expect(y).toBeCloseTo(500);
    expect(step).toBeNull();
    expect(section().style.getPropertyValue("--keyboard-lift")).toBe("");
    expect(body.classList.contains("keyboard-moving")).toBe(false);
    window.close();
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
    window.App.chatScroll = { floorTop: () => 1092 };
    expect(resizeTarget(-22)).toBe(1092);
    document.documentElement.classList.remove("native-chat");
    expect(resizeTarget(-22)).toBeNull();
    window.close();
  });

  it("cancels the keyboard ride when a chat jump takes ownership", () => {
    const { window, tell } = phone({ app: true });
    const frames = new Map();
    window.requestAnimationFrame = fn => { frames.set(1, fn); return 1; };
    window.cancelAnimationFrame = id => frames.delete(id);
    window.document.querySelector(".container").getBoundingClientRect = () => ({ bottom: 1200 });
    tell(comes.detail);
    expect(frames.size).toBe(1);
    window.App.composerKeyboard.anchor();
    expect(frames.size).toBe(0);
    window.close();
  });

  it("leaves the question Send put at the top where it is when the keyboard goes", () => {
    const { window, tell, body } = phone({ app: true });
    let y = 500;
    Object.defineProperty(window, "scrollY", { get: () => y });
    Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 3000 });
    window.scrollTo = (_, next) => { y = next; };
    window.document.querySelector(".container").getBoundingClientRect = () => ({ bottom: 1200 });
    // The floor under the newest question (chat-scroll.js) grows before the
    // room goes, never after: the page is never a frame shorter.
    const roomWhenFloorMoved = [];
    window.App.chatScroll = { floorTop: () => 2100, changed: () => roomWhenFloorMoved.push(body.classList.contains("keyboard-room")) };
    tell({ ...comes.detail, duration: 0 });
    expect(y).toBeGreaterThan(500);
    // Send: the thread jumps to its new question, below what rode up.
    window.App.composerKeyboard.anchor();
    y = 2100;
    tell({ ...goes.detail, duration: 0 });
    expect(y).toBe(2100);
    expect(body.classList.contains("keyboard-room")).toBe(false);
    expect(roomWhenFloorMoved).toEqual([true, true]);
    window.close();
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
