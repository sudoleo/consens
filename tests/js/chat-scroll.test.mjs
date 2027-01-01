import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// Geometry is faked: askAt is the question's document position, height the
// natural document height before a live line folds.
function boot({ reduced = false, desktop = false, mode = "agent", askAt = 2000, executing = false } = {}) {
  let y = 0, height = 3200, now = 0, serial = 0, resize, ask = askAt;
  let working = executing;
  let ride = null;
  const frames = new Map(), timers = new Map(), observed = new Map();
  // The system moves the page whether or not it gets to a frame of its own.
  const carry = () => {
    if (!ride || now < ride.at) return;
    const part = Math.min(1, (now - ride.at) / 290), done = part * part * (3 - 2 * part);
    y += ride.by * (done - ride.done); ride.done = done;
    if (part === 1) { y = Math.round(y); ride = null; }
    result.window.dispatchEvent(new result.window.Event("scroll"));
  };
  let visible = { runId: "one", config: { executionMode: mode, agentMode: true } };
  let basis = null;
  const result = loadScripts(["static/js/app-core.js", "static/js/chat-scroll.js"], {
    body: '<main class="container"><div id="threadPendingAsk" hidden></div><div id="threadAsk">New question</div><section class="input-section"><textarea id="questionInput"></textarea></section></main>',
    before(window) {
      window.matchMedia = query => ({ matches: query.includes("pointer: fine") ? desktop : reduced && query.includes("reduce") });
      window.App = { runRegistry: { visible: () => visible, isAuthCurrent: () => true, getSelectedConversationIdentity: () => basis,
        isExecuting: runId => working && runId === visible?.runId } };
      Object.defineProperty(window, "scrollY", { get: () => y });
      // The actual scroll extent includes the CSS minimum height.
      const floor = () => parseFloat(/([\d.]+)px\)$/.exec(window.document.querySelector(".container")?.style.minHeight || "")?.[1]) || 0;
      Object.defineProperty(window.document.documentElement, "scrollHeight", { get: () => Math.max(height, floor()) });
      window.innerHeight = 800;
      window.visualViewport = new window.EventTarget();
      window.performance.now = () => now;
      window.requestAnimationFrame = fn => { const id = ++serial; frames.set(id, fn); return id; };
      window.cancelAnimationFrame = id => frames.delete(id);
      window.setTimeout = (fn, delay) => { const id = ++serial; timers.set(id, { fn, at: now + delay }); return id; };
      window.clearTimeout = id => timers.delete(id);
      // As measured in WebKit on iOS: a smooth ride goes on under later writes,
      // which only shift it, and gives way to nothing but another ride. One to
      // where the page stands is none.
      window.scrollTo = vi.fn(({ top, behavior }) => {
        if (behavior === "smooth") { if (Math.abs(top - y) > .5) ride = { by: top - y, done: 0, at: now + 40 }; return; }
        y = top; window.dispatchEvent(new window.Event("scroll"));
      });
      window.scrollBy = ({ top, behavior }) => window.scrollTo({ top: y + top, behavior });
      window.ResizeObserver = class { constructor(fn) { resize = fn; } observe(node, options) { observed.set(node, options); } };
    }
  });
  const { document } = result;
  // As in the app (base.css); jsdom's default is 8px.
  document.body.style.margin = "0";
  const question = document.getElementById("threadAsk");
  question.getClientRects = () => [{}];
  question.getBoundingClientRect = () => ({ top: ask - y, bottom: ask + 40 - y });
  const column = document.querySelector(".container");
  // The column is as tall as its floor, at least (min-height).
  const floor = () => parseFloat(/([\d.]+)px\)$/.exec(column.style.minHeight || "")?.[1]) || 0;
  column.getBoundingClientRect = () => ({ top: -y, bottom: Math.max(height, floor()) - y });
  column.getClientRects = () => [{}];
  result.window.App.chatScroll.project(visible);
  // The reserve closes the content; the composer has no height here.
  // With a floor above the content, the reserve fills the room between them.
  document.querySelector(".chat-scroll-reserve").getBoundingClientRect = () => ({ top: height - y,
    bottom: Math.max(height, floor()) - y });
  return { ...result, frames, observed,
    tick(count = 40, frameMs = 16) {
      for (let i = 0; i < count; i++) {
        now += frameMs;
        carry();
        for (const [id, timer] of timers) {
          if (timer.at > now) continue;
          timers.delete(id);
          timer.fn();
        }
        const current = [...frames.values()];
        frames.clear();
        current.forEach(fn => fn(now));
      }
    },
    grow(amount, entries) { height += amount; resize(entries); },
    stall(ms) { now += ms; carry(); },
    moveAsk(to) { ask = to; },
    wheel(delta = -100) { result.window.dispatchEvent(new result.window.WheelEvent("wheel", { deltaY: delta })); },
    scroll(top) { y = top; result.window.dispatchEvent(new result.window.Event("scroll")); },
    stop() { working = false; },
    show(next, before, options) { visible = next; before?.(); result.window.App.chatScroll.project(next, options); },
    saved(id = 'saved') { visible = null; basis = { bookmarkId: id, executionMode: mode }; result.window.App.chatScroll.project(null); },
  };
}

describe("conversation scroll", () => {
  it("restores a reader clamped during a handover in the same chat only", () => {
    const app = boot();
    const chat = app.window.App.chatScroll;
    app.saved("here");
    app.scroll(438);
    const restore = chat.preserveTurn();
    app.show({ runId: "next", basis: { bookmarkId: "here" }, config: { executionMode: "agent" } });
    app.scroll(357);
    restore();
    expect(app.window.scrollY).toBe(438);
    const another = chat.preserveTurn();
    app.saved("elsewhere");
    app.scroll(80);
    another();
    expect(app.window.scrollY).toBe(80);
    app.window.close();
  });

  it.each([["stays with it", false, 120], ["scrolled away meanwhile", true, 300]])("goes back to where it was read when the message waits for the network: %s", (_, away, top) => {
    const app = boot({ executing: true });
    const chat = app.window.App.chatScroll;
    app.scroll(120);
    chat.sent();
    app.tick(40);
    expect(app.window.scrollY).toBeGreaterThan(1000);
    if (away) { app.wheel(-100); app.scroll(300); }
    chat.unsent()();
    app.tick(40);
    expect(app.window.scrollY).toBe(top);
    app.window.close();
  });

  it.each(["desktop", "phone", "interrupted"])("measures a fresh projection after the editor clears on %s", view => {
    const app = boot({ desktop: view === "desktop", executing: true });
    const read = vi.spyOn(app.document.getElementById("threadAsk"), "getClientRects");
    if (view !== "desktop") app.document.documentElement.classList.add("native-chat");
    app.show({ runId: "next", config: { executionMode: "agent" } }, null, { rendering: true });
    const chat = app.window.App.chatScroll;
    chat.changed({ rendered: true });
    chat.sent();
    chat.changed({ rendered: true });
    if (view === "interrupted") app.wheel();
    expect(read).not.toHaveBeenCalled();
    app.tick(1);
    expect(read).toHaveBeenCalledOnce();
    expect(app.window.scrollY > 0).toBe(view !== "interrupted");
    app.tick(25);
    expect(app.window.scrollY).toBe(view === "interrupted" ? 0 : 2400);
  });

  function nativeStream(options = {}) {
    const app = boot({ executing: true, ...options });
    const { App } = app.window;
    const scrollChat = vi.fn(async () => true);
    App.native = { can: feature => feature === "chat-scroll", scrollChat };
    App.nativeChat = { sync: vi.fn(), scrollChannel: () => "field" };
    app.document.documentElement.classList.add("native-chat");
    return { app, scrollChat, chat: App.chatScroll };
  }

  it("hands a send and growing reply to the phone once per destination, without a frame loop", () => {
    const { app, scrollChat, chat } = nativeStream();
    app.scroll(2100);
    chat.sent();
    app.tick(2);
    expect(scrollChat.mock.calls).toEqual([["field", "send", 2400]]);
    expect(app.frames.size).toBe(0);
    app.scroll(2230);
    app.grow(18);
    app.grow(15);
    app.tick(3);
    chat.changed();
    app.tick();
    expect(scrollChat.mock.calls).toEqual([["field", "send", 2400], ["field", "follow", 2433]]);
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    expect(app.frames.size).toBe(0);
    app.scroll(2433);
    app.grow(24);
    app.tick(3);
    expect(scrollChat).toHaveBeenLastCalledWith("field", "follow", 2457);
  });

  it("goes most of a long way to a sent message itself, and lets the phone ride only the rest", () => {
    const { app, scrollChat, chat } = nativeStream();
    app.scroll(300);
    chat.sent();
    app.tick(1);
    // Moved there by the phone, the window stood empty until it was drawn.
    expect(app.window.scrollY).toBe(2280);
    expect(scrollChat).not.toHaveBeenCalled();
    app.tick(1);
    expect(scrollChat.mock.calls).toEqual([["field", "send", 2400]]);
  });

  it.each(["touch", "selection", "run", "hidden", "up", "modal"])(
    "stops a native send on %s and ignores a late refusal", async reason => {
      const { app, scrollChat, chat } = nativeStream();
      let reply;
      scrollChat.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
      app.scroll(1650);
      chat.sent();
      app.tick(2);
      app.scroll(1700);
      if (reason === "touch") app.window.dispatchEvent(new app.window.Event("touchstart"));
      if (reason === "selection") {
        app.window.getSelection = () => ({ isCollapsed: false });
        app.document.dispatchEvent(new app.window.Event("selectionchange"));
      }
      if (reason === "run") app.show(null);
      if (reason === "hidden") {
        Object.defineProperty(app.document, "hidden", { value: true });
        app.document.dispatchEvent(new app.window.Event("visibilitychange"));
      }
      if (reason === "up") app.scroll(1500);
      if (reason === "modal") app.document.body.insertAdjacentHTML("beforeend", "<dialog open></dialog>");
      app.grow(30);
      app.tick(3);
      expect(scrollChat.mock.calls).toEqual([["field", "send", 2400], ["field", "stop"]]);
      reply(false);
      await Promise.resolve();
      app.tick();
      expect(app.window.scrollTo).not.toHaveBeenCalled();
      expect(scrollChat).toHaveBeenCalledTimes(2);
      if (reason === "modal") {
        const dialog = app.document.querySelector("dialog");
        dialog.open = false;
        dialog.dispatchEvent(new app.window.Event("close"));
        app.tick(2);
        expect(scrollChat).toHaveBeenLastCalledWith("field", "follow", 2430);
      }
    });

  it.each(["missing", "refused", "failed"])("keeps a working page ride when native scrolling is %s", async reason => {
    const { app, chat, scrollChat } = nativeStream();
    if (reason === "missing") app.window.App.native.can = () => false;
    if (reason === "refused") scrollChat.mockResolvedValue(false);
    if (reason === "failed") scrollChat.mockRejectedValue(new Error("unavailable"));
    app.scroll(2250);
    chat.sent();
    app.tick(2);
    await Promise.resolve();
    app.tick(60);
    expect(app.window.scrollY).toBe(2400);
    expect(scrollChat).toHaveBeenCalledTimes(reason === "missing" ? 0 : 1);
    expect(app.frames.size).toBe(0);
  });

  it("keeps following if the next reasoning line arrives before a draft clamp's scroll event", () => {
    const { app, chat, scrollChat } = nativeStream();
    app.scroll(2400);
    chat.sent();
    app.tick(3);
    app.grow(-260);
    chat.fitFloor(-260);
    app.grow(65);
    app.scroll(2140);
    app.tick(2);
    expect(scrollChat).toHaveBeenLastCalledWith("field", "follow", 2205);
    app.dom.window.close();
  });

  it("respects reduced motion even when the phone can drive the chat", () => {
    const { app, chat, scrollChat } = nativeStream({ reduced: true });
    chat.sent();
    app.tick(2);
    app.grow(50);
    app.tick(1);
    expect(app.window.scrollY).toBe(2450);
    expect(scrollChat).not.toHaveBeenCalled();
  });

  it("lets UIKit carry the last 120 pixels to a question without a live answer", () => {
    const { app, chat, scrollChat } = nativeStream({ executing: false });
    chat.sent();
    app.tick(1);
    expect(app.window.scrollY).toBe(1880);
    app.tick(1);
    expect(app.window.scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: "smooth", top: 2000 }));
    app.tick(30);
    expect(app.window.scrollY).toBe(2000);
    expect(scrollChat).not.toHaveBeenCalled();
    expect(app.frames.size).toBe(0);
  });

  it("uses the first desktop frame and finishes with the composer's glide", () => {
    const app = boot({ desktop: true });
    app.window.App.motion = { ms: () => 320 };
    app.window.App.chatScroll.sent();
    app.tick(1);
    expect(app.window.scrollY).toBeGreaterThan(0);
    app.tick(19);
    expect(app.window.scrollY).toBe(2000);
    app.dom.window.close();
  });

  it("starts moving a native follow-up on the first frame and yields immediately to a touch", () => {
    const app = boot();
    app.document.documentElement.classList.add("native-chat");
    app.window.App.motion = { ms: () => 240 };
    app.window.App.chatScroll.sent();
    app.tick(1);
    const y = app.window.scrollY;
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(2000);
    app.document.body.dispatchEvent(new app.window.Event("touchstart", { bubbles: true }));
    app.tick(20);
    expect(app.window.scrollY).toBe(y);
    app.window.App.chatScroll.sent();
    app.tick(15);
    expect(app.window.scrollY).toBe(2000);
  });

  it("never spends a WebKit pause in a single frame of an iPhone send", () => {
    const app = boot({ askAt: 700 });
    app.document.documentElement.classList.add("native-chat");
    app.window.App.chatScroll.sent();
    app.tick(3);
    const before = app.window.scrollY;
    app.stall(144);
    app.tick(1);
    const step = app.window.scrollY - before;
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(90);
    app.tick(10);
    expect(app.window.scrollY).toBe(700);
  });

  it.each([30, 60, 120])("keeps the normal iPhone send on time at %i Hz", hz => {
    const app = boot({ askAt: 700 });
    app.document.documentElement.classList.add("native-chat");
    app.window.App.chatScroll.sent();
    app.tick(hz / 5 - 1, 1000 / hz);
    expect(app.window.scrollY).toBeLessThan(700);
    // The first step is limited to 16 ms, even on a 30 Hz display.
    app.tick(2, 1000 / hz);
    expect(app.window.scrollY).toBe(700);
  });

  it.each([30, 60, 120])("resumes a send and live reply at the iPhone's last %i Hz pace", hz => {
    function steps(pause) {
      const app = boot({ executing: true });
      app.document.documentElement.classList.add("native-chat");
      const next = () => {
        app.tick(3, 1000 / hz);
        const before = app.window.scrollY;
        app.stall(pause);
        app.tick(1, 1000 / hz);
        return app.window.scrollY - before;
      };
      app.window.App.chatScroll.sent();
      const send = next();
      app.tick(30, 1000 / hz);
      expect(app.window.scrollY).toBe(2400);
      app.grow(500);
      return [send, next()];
    }
    const normal = steps(0), after = steps(144);
    expect(normal.every(step => step > 0)).toBe(true);
    expect(after).toEqual(normal);
  });

  it("resumes a growing iPhone reply at reading speed after a busy frame", () => {
    const app = boot({ executing: true });
    app.document.documentElement.classList.add("native-chat");
    app.scroll(2400);
    app.window.App.chatScroll.sent();
    app.tick(20);
    app.grow(500);
    app.tick(1);
    const before = app.window.scrollY;
    app.stall(144);
    app.tick(1);
    expect(app.window.scrollY - before).toBeGreaterThan(0);
    expect(app.window.scrollY - before).toBeLessThan(75);
    app.tick();
    expect(app.window.scrollY).toBe(2900);
  });

  it("eases a moving target across the remaining phone frames", () => {
    const app = boot({ askAt: 400 });
    app.document.documentElement.classList.add("native-chat");
    app.window.App.chatScroll.sent();
    app.tick(6);
    const before = app.window.scrollY;
    app.moveAsk(700);
    app.tick(1);
    expect(app.window.scrollY - before).toBeGreaterThan(0);
    expect(app.window.scrollY - before).toBeLessThan(145);
    app.tick(6);
    expect(app.window.scrollY).toBe(700);
    app.dom.window.close();
  });

  it.each(["desktop", "phone", "native"])("lets a late paragraph follow at streaming speed across the end of Send on %s", device => {
    const app = boot({ executing: true, desktop: device === "desktop" });
    if (device === "native") app.document.documentElement.classList.add("native-chat");
    app.scroll(1800);
    app.window.App.chatScroll.sent();
    app.tick(device === "native" ? 11 : device === "desktop" ? 13 : 15);
    const positions = [app.window.scrollY];
    app.grow(300);
    for (let i = 0; i < 40; i++) {
      app.tick(1);
      positions.push(app.window.scrollY);
    }
    const steps = positions.slice(1).map((y, i) => y - positions[i]);
    expect(Math.max(...steps)).toBeLessThan(80);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    expect(positions.at(-1)).toBe(2700);
    app.dom.window.close();
  });

  it.each(["web", "native"])("follows growing text at the same pace at 30, 60 and 120 Hz on %s", device => {
    const positions = [30, 60, 120].map(hz => {
      const app = boot({ executing: true, desktop: true });
      if (device === "native") app.document.documentElement.classList.add("native-chat");
      const frame = 1000 / hz;
      app.window.App.chatScroll.sent();
      app.tick(hz, frame);
      expect(app.window.scrollY).toBe(2400);
      app.grow(240);
      const samples = [];
      let before = app.window.scrollY;
      for (let i = 1; i <= hz / 2; i++) {
        app.tick(1, frame);
        const step = app.window.scrollY - before;
        if (i === 1 && hz >= 60) expect(step).toBeLessThan(14);
        expect(step).toBeGreaterThanOrEqual(0);
        expect(app.window.scrollY).toBeLessThanOrEqual(2640);
        if (i % (hz / 10) === 0) samples.push(app.window.scrollY);
        before = app.window.scrollY;
      }
      expect(before).toBe(2640);
      app.dom.window.close();
      return samples;
    });
    expect(positions[1]).toEqual(positions[0]);
    expect(positions[2]).toEqual(positions[0]);
  });

  it("resumes a web reply without adding a stalled frame to the next step", () => {
    const steps = pause => {
      const app = boot({ desktop: true, executing: true });
      app.window.App.chatScroll.sent();
      app.tick();
      app.grow(500);
      app.tick(3);
      const before = app.window.scrollY;
      app.stall(pause);
      app.tick(1);
      const step = app.window.scrollY - before;
      app.dom.window.close();
      return step;
    };
    const regular = steps(0);
    // Two skipped refreshes on a 60 Hz screen make a gap of exactly
    // 50 ms. The frame after it must not travel for all three.
    for (const gap of [33.3, 49.9, 50, 196]) expect(steps(gap - 16), String(gap)).toBe(regular);
  });

  it.each(["tap", "drag", "cancel"])("keeps the first words still under a finger until release (%s)", kind => {
    const app = boot({ executing: true });
    app.document.documentElement.classList.add("native-chat");
    const { chatScroll, runRegistry } = app.window.App;
    app.scroll(1800);
    chatScroll.sent();
    app.tick(4);
    const touch = type => app.window.dispatchEvent(new app.window.Event(type));
    touch("touchstart");
    if (kind === "drag") app.scroll(app.window.scrollY - 50);
    const held = app.window.scrollY;
    runRegistry.visible().consensus = { streamText: "First words" };
    app.grow(300);
    app.tick();
    expect(app.window.scrollY).toBe(held);
    touch(kind === "cancel" ? "touchcancel" : "touchend");
    app.tick();
    expect(app.window.scrollY).toBe(kind === "tap" ? 2700 : held);
    app.dom.window.close();
  });

  function nativeLatest(options = {}) {
    const app = boot(options);
    app.document.documentElement.classList.add("native-chat");
    const rides = () => app.window.scrollTo.mock.calls.filter(([to]) => to.behavior === "smooth");
    return { app, rides };
  }

  it("lets the system scroll to Latest on iPhone, over the last screen only", () => {
    const { app, rides } = nativeLatest();
    app.window.App.chatScroll.latest();
    app.tick(1);
    expect(app.window.scrollY).toBe(1600);
    app.tick(1);
    expect(rides()).toEqual([[expect.objectContaining({ top: 2400, behavior: "smooth" })]]);
    // The page misses its frames; the ride goes on without them.
    app.stall(200);
    const y = app.window.scrollY;
    expect(y).toBeGreaterThan(1700);
    app.tick(30);
    expect(app.window.scrollY).toBe(2400);
    expect(rides()).toHaveLength(1);
    expect(app.frames.size).toBe(0);
  });

  it("waits for a system scroll that starts late, then lets go of one that never moves", () => {
    const { app, rides } = nativeLatest();
    app.scroll(1800);
    const scrollTo = app.window.scrollTo;
    app.window.scrollTo = vi.fn();
    app.window.App.chatScroll.latest();
    app.tick(15);
    expect(app.window.scrollTo).toHaveBeenCalledTimes(1);
    app.window.scrollTo = scrollTo;
    app.tick(60);
    expect(rides().length).toBeGreaterThan(0);
    expect(app.window.scrollY).toBe(2400);
    expect(app.frames.size).toBe(0);
  });

  it("rests under a finger on the way to Latest", () => {
    const { app } = nativeLatest();
    app.scroll(1800);
    app.window.App.chatScroll.latest();
    app.tick(12);
    const y = app.window.scrollY;
    expect(y).toBeGreaterThan(1850);
    expect(y).toBeLessThan(2350);
    app.document.body.dispatchEvent(new app.window.Event("touchstart", { bubbles: true }));
    app.tick(40);
    expect(app.window.scrollY).toBeGreaterThanOrEqual(y);
    expect(app.window.scrollY).toBeLessThan(y + 60);
    app.window.App.chatScroll.latest(); app.tick();
    expect(app.window.scrollY).toBe(2400);
  });

  it("reaches an end that moves during the system's ride", () => {
    const { app } = nativeLatest();
    app.scroll(1800);
    app.window.App.chatScroll.latest();
    app.tick(12);
    // A turn that comes into view is taller than it was taken for.
    app.document.querySelector(".chat-scroll-reserve").getBoundingClientRect = () => ({ bottom: 3200 - app.window.scrollY });
    app.grow(300);
    app.tick(60);
    expect(app.window.scrollY).toBe(2700);
    expect(app.frames.size).toBe(0);
  });

  it("does not turn back when a turn above grew during the system's ride", () => {
    const { app } = nativeLatest();
    app.scroll(1800);
    app.window.App.chatScroll.latest();
    app.tick(12);
    // WebKit's scroll anchoring already moved the page along.
    app.grow(200); app.scroll(app.window.scrollY + 200);
    let y = app.window.scrollY;
    for (let i = 0; i < 60; i++) {
      app.tick(1);
      expect(app.window.scrollY).toBeGreaterThanOrEqual(y - .5);
      y = app.window.scrollY;
    }
    expect(y).toBe(2600);
    expect(app.frames.size).toBe(0);
  });

  it("puts another chat exactly in its place while the old ride still runs", () => {
    const { app } = nativeLatest({ askAt: 900 });
    app.saved("first"); app.scroll(1800);
    app.window.App.chatScroll.latest();
    app.tick(12);
    app.saved("second");
    app.window.App.chatScroll.opened();
    app.tick(60);
    expect(app.window.scrollY).toBe(900);
  });

  it("settles an iPhone opening only on layout changes and leaves the first touch alone", () => {
    const app = boot();
    app.document.documentElement.classList.add("native-chat");
    app.saved();
    const box = vi.spyOn(app.document.getElementById("threadAsk"), "getBoundingClientRect");
    expect(app.observed.get(app.document.querySelector(".container"))?.box).toBe("border-box");
    app.window.App.chatScroll.opened();
    app.tick(12);
    expect(box).toHaveBeenCalledTimes(2);
    expect(app.frames.size).toBe(0);
    app.moveAsk(2100); app.grow(100);
    expect(app.window.scrollY).toBe(2100);
    app.document.body.dispatchEvent(new app.window.Event("touchstart", { bubbles: true }));
    app.moveAsk(2200); app.grow(100);
    app.tick();
    expect(app.window.scrollY).toBe(2100);
    app.window.App.chatScroll.opened();
    app.tick();
    app.moveAsk(2300); app.grow(100);
    expect(app.window.scrollY).toBe(2200);
    app.dom.window.close();
  });

  // The tap also renders the new run: its first frame comes late. Counted
  // from the tap, 60ms of the 240 were 58% of the way in that one frame.
  it("starts the ride at its beginning however late the first frame comes", () => {
    const app = boot({ askAt: 700 });
    app.document.documentElement.classList.add("native-chat");
    app.window.App.motion = { ms: () => 240 };
    app.window.App.chatScroll.sent();
    app.stall(64);
    app.tick(1);
    const first = app.window.scrollY;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(700 * .2);
    // Later frames keep the clock: the ride takes its time once, no longer.
    app.tick(1);
    expect(app.window.scrollY).toBeGreaterThan(first);
    app.tick(13);
    expect(app.window.scrollY).toBe(700);
    app.dom.window.close();
  });

  it("sets off just short of the question from further up than one screen, and rides within one", () => {
    const path = (askAt, desktop) => {
      const app = boot({ desktop, askAt }), seen = [];
      app.window.App.chatScroll.sent();
      for (let i = 0; i < 20; i++) { app.tick(1); seen.push(app.window.scrollY); }
      app.dom.window.close();
      return seen;
    };
    for (const desktop of [true, false]) {
      const far = path(2000, desktop), near = path(700, desktop);
      expect(far.find(Boolean)).toBeGreaterThanOrEqual(1880);
      expect(near.find(Boolean)).toBeLessThan(200);
      for (const seen of [far, near]) {
        expect(seen).toEqual([...seen].sort((a, b) => a - b));
        expect(seen[17]).toBe(seen.at(-1));
      }
      expect([far.at(-1), near.at(-1)]).toEqual([2000, 700]);
    }
  });

  it("restarts following for a new message sent into a running answer", () => {
    const app = boot({ executing: true, desktop: true });
    const message = app.document.createElement("p");
    app.document.querySelector(".container").append(message);
    let at = 3000;
    message.getClientRects = () => (at === null ? [] : [{}]);
    message.getBoundingClientRect = () => ({ top: at - app.window.scrollY });
    const { reach } = app.window.App.chatScroll;
    expect(reach(message)).toBe(true);
    app.tick(16);
    // The end of the page: the lines under the message stay in view with it.
    expect(app.window.scrollY).toBe(2400);
    app.grow(300);
    app.tick(120);
    expect([app.window.scrollY, app.document.body.className]).toEqual([2700, "chat-scroll-attached"]);
    // Reach the message first, then follow to the end of the reply.
    app.scroll(100);
    at = 2500;
    reach(message);
    for (let i = 0; i < 20 && app.document.body.classList.contains("chat-scroll-following"); i++) app.tick(1);
    expect(app.window.scrollY).toBe(2500);
    app.tick();
    expect(app.window.scrollY).toBe(2700);
    app.scroll(100);
    at = null;
    expect([reach(message), reach(null)]).toEqual([false, false]);
    app.tick(20);
    expect(app.window.scrollY).toBe(100);
    app.dom.window.close();
  });

  it("finishes a phone jump when activity above the reader grows during it", () => {
    const app = boot();
    app.document.documentElement.classList.add("native-chat");
    app.scroll(1800);
    const activity = app.document.createElement("div");
    app.document.querySelector(".container").prepend(activity);
    let bottom = 900;
    activity.getBoundingClientRect = () => ({ bottom: bottom - app.window.scrollY });
    app.window.App.chatScroll.latest();
    app.tick(5);
    const restore = app.window.App.chatScroll.preserveAbove(activity);
    bottom += 120;
    app.grow(120);
    restore();
    app.tick();
    expect(app.window.scrollY).toBe(2520);
    expect(app.document.body.classList.contains("chat-scroll-following")).toBe(false);
    app.dom.window.close();
  });

  it("keeps the lower edge of a folding question until the reader takes over", () => {
    const app = boot({ askAt: 400 });
    const ask = app.document.getElementById("threadAsk");
    ask.className = "thread-ask is-open is-long";
    ask.innerHTML = '<div class="thread-ask-text"></div><button class="thread-ask-more" aria-expanded="true"></button>';
    const button = ask.lastElementChild;
    let edge = 1350;
    button.getBoundingClientRect = () => ({ top: edge - app.window.scrollY });
    app.scroll(1200);
    button.click();
    edge -= 300;
    app.tick(1);
    expect(button.getBoundingClientRect().top).toBe(150);
    app.wheel();
    app.scroll(780);
    edge -= 300;
    app.tick();
    expect(app.window.scrollY).toBe(780);
    app.dom.window.close();
  });

  it("reckons the next correction from where the page will be, while iOS still reports the place before", () => {
    const app = boot();
    app.document.documentElement.classList.add("native-chat");
    app.scroll(1200);
    const moved = [];
    app.window.scrollBy = ({ top }) => { moved.push(top); };
    const { carry, settled } = app.window.App.chatScroll;
    carry(-60);
    expect(settled()).toBe(1140);
    carry(-40);
    expect(moved).toEqual([-60, -40]);
    expect(settled()).toBe(1100);
    // Somewhere else altogether it was the reader.
    app.window.scrollTo({ top: 1500 });
    expect(settled()).toBe(1500);
    app.dom.window.close();
  });

  it("drops a fold and a late picture correction when switching saved chats", () => {
    const app = boot();
    app.saved("a");
    app.scroll(1200);
    const edge = app.document.getElementById("threadAsk");
    let top = 900;
    edge.getBoundingClientRect = () => ({ top: top - app.window.scrollY, bottom: top + 50 - app.window.scrollY });
    const restore = app.window.App.chatScroll.preserveAbove(edge);
    app.window.App.chatScroll.holdLine(edge);
    expect(app.document.body.classList.contains("chat-scroll-holding")).toBe(true);
    app.saved("b");
    top += 160;
    restore();
    app.tick();
    expect(app.window.scrollY).toBe(1200);
    expect(app.document.body.classList.contains("chat-scroll-holding")).toBe(false);
    app.dom.window.close();
  });

  it("pins the first paragraph still in view when a correction above it adds lines", () => {
    const app = boot();
    app.scroll(1200);
    const answer = app.document.createElement('div');
    app.document.querySelector('.container').prepend(answer);
    answer.innerHTML = '<p>Corrected</p><p>Reading</p>';
    let edge = 1140;
    answer.getBoundingClientRect = () => ({ top: 800 - app.window.scrollY });
    answer.firstChild.getBoundingClientRect = () => ({ bottom: edge - app.window.scrollY });
    answer.lastChild.getBoundingClientRect = () => ({ top: edge + 12 - app.window.scrollY, bottom: 200 });
    const restore = app.window.App.chatScroll.preserveReadingPlace(answer);
    edge += 84;
    restore();
    expect(answer.lastChild.getBoundingClientRect().top).toBe(-48);
    app.scroll(900);
    expect(app.window.App.chatScroll.preserveReadingPlace(answer)).toBeNull();
    app.dom.window.close();
  });

  it("keeps the newest answer clear of a late review only at the bottom", () => {
    const app = boot();
    const review = app.document.createElement("div");
    app.document.querySelector(".container").prepend(review);
    review.getBoundingClientRect = () => ({ bottom: 240 });
    const keep = () => app.window.App.chatScroll.preserveAbove(review, null, { keepEnd: true });
    const end = 3200 - app.window.innerHeight;
    app.scroll(end);
    const restore = keep();
    app.grow(126);
    restore();
    expect(app.window.scrollY).toBe(end + 126);
    app.scroll(end + 106);
    expect(keep()).toBeNull();
    app.scroll(end + 126);
    const old = keep();
    app.saved("another");
    app.grow(80);
    old();
    expect(app.window.scrollY).toBe(end + 126);
  });

  it('keeps the reading position when offscreen activity shrinks, including native anchoring', () => {
    const app = boot();
    app.scroll(1200);
    const activity = app.document.createElement('div');
    app.document.querySelector('.container').prepend(activity);
    let bottom = 900;
    activity.getBoundingClientRect = () => ({bottom: bottom - app.window.scrollY});
    let restore = app.window.App.chatScroll.preserveAbove(activity);
    bottom -= 240;
    restore();
    expect(app.window.scrollY).toBe(960);
    restore = app.window.App.chatScroll.preserveAbove(activity);
    bottom -= 180;
    app.scroll(780); // Browser already compensated for this layout change.
    app.window.scrollTo.mockClear();
    restore();
    expect(app.window.scrollY).toBe(780);
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.scroll(0);
    expect(app.window.App.chatScroll.preserveAbove(activity)).toBeNull();
    app.dom.window.close();
  });

  it.each(['agent', 'consensus'])('revealing a %s question outside a live run leaves the answer still', mode => {
    const app = boot({ mode });
    app.window.App.revealSentMessage(); app.tick(8);
    expect(app.window.scrollY).toBeGreaterThan(0);
    expect(app.window.scrollY).toBeLessThan(2000);
    app.tick();
    expect(app.window.scrollY).toBe(2000);
    expect(app.document.body.classList.contains('chat-scroll-following')).toBe(false);
    app.window.scrollTo.mockClear();
    app.grow(900); app.tick();
    app.show({ runId: 'one', finishedAt: 123, config: { executionMode: mode, agentMode: true } });
    app.grow(48); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    expect(app.window.scrollY).toBe(2000);
    app.dom.window.close();
  });

  it('follows the question while the thread settles during the jump', () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick(6);
    app.moveAsk(2300); // The previous turn moved into the history above it.
    app.tick();
    expect(app.window.scrollY).toBe(2300);
    app.dom.window.close();
  });

  it('stops at the end when the question cannot reach the top', () => {
    const app = boot({ askAt: 3000 });
    app.window.App.revealSentMessage(); app.tick();
    expect(app.window.scrollY).toBe(2400);
    app.dom.window.close();
  });

  const floorOf = app => app.document.querySelector('.container').style.minHeight;

  it.each(["agent", "consensus"])("does not reserve a screen under a saved %s follow-up", mode => {
    const app = boot({ mode, askAt: 3000.3 });
    app.saved();
    app.window.App.chatScroll.opened();
    app.tick();
    expect(app.window.scrollY).toBe(2400);
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    app.document.body.classList.add("is-hero");
    app.grow(0);
    expect(floorOf(app)).toBe("");
    app.dom.window.close();
  });

  it("counts keyboard room once on a short page", () => {
    const app = boot({ askAt: 100 });
    let room = 328;
    app.window.App.composerKeyboard = { room: () => room };
    app.grow(-2800);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px - 328px), 0px)");
    room = 0;
    app.grow(0);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 0px)");
    app.dom.window.close();
  });

  it("follows a reply past the question even if the run finishes during Send", () => {
    const app = boot({ askAt: 3000, executing: true });
    app.window.App.chatScroll.sent();
    app.tick(5); app.stop(); app.tick(30);
    expect(app.window.scrollY).toBe(2400);
    app.grow(250); app.tick(28);
    expect(app.window.scrollY).toBe(2650);
    app.grow(1800); app.tick();
    expect(app.window.scrollY).toBe(4450);
    app.tick(60);
    app.grow(400); app.tick();
    expect(app.window.scrollY).toBe(4450);
    app.dom.window.close();
  });

  it("gives scrolling priority while a short reply grows, and goes on under typing", () => {
    for (const action of ["key", "native", "scroll"]) {
      const app = boot({ askAt: 3000, executing: true });
      app.window.App.chatScroll.sent();
      app.tick(action === "scroll" ? 40 : 5);
      if (action === "key") app.window.dispatchEvent(new app.window.KeyboardEvent("keydown", { key: "a" }));
      else if (action === "native") app.window.App.chatScroll.writing();
      else app.wheel();
      const y = app.window.scrollY;
      app.grow(400); app.tick();
      expect(app.window.scrollY, action).toBe(action === "scroll" ? y : 2800);
      app.dom.window.close();
    }
  });

  it("keeps following after the browser clamps a collapsed tool to the new end", () => {
    const app = boot({ askAt: 3000, executing: true });
    app.window.App.chatScroll.sent(); app.tick();
    app.grow(300); app.tick();
    app.grow(-300);
    const end = app.document.documentElement.scrollHeight - 800;
    expect(end).toBeLessThanOrEqual(2464);
    app.scroll(end);
    app.grow(400); app.tick();
    expect(app.window.scrollY).toBe(2800);
    app.dom.window.close();
  });

  it("keeps the page as long as it was when the answer takes the place of more lines than the room holds", () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(0);
    app.scroll(2400);
    const message = app.document.createElement("p");
    app.document.querySelector(".container").append(message);
    let at = 2600;
    message.getClientRects = () => [{}];
    message.getBoundingClientRect = () => ({ top: at - app.window.scrollY });
    const { makeRoom } = app.window.App.chatScroll;
    app.window.scrollTo.mockClear();
    makeRoom(message, 150);
    app.grow(-90); app.tick(2);
    app.grow(-60); app.tick(2);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 3200px)");
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    // Taller lines than the window: the chat goes along, so the message stays in view.
    at = 2100;
    makeRoom(message, 500);
    expect(app.window.scrollY).toBe(2100);
    // A helper's window has its own scroll and leaves the page alone.
    const dialog = app.document.createElement("dialog");
    app.document.querySelector(".container").append(dialog);
    dialog.append(message);
    at = 1000;
    makeRoom(message, 500);
    expect(app.window.scrollY).toBe(2100);
    app.dom.window.close();
  });

  it("holds the first three lines under a generated picture only while the phone waits for text", () => {
    const app = boot({ executing: true });
    const main = app.document.querySelector(".container");
    main.insertAdjacentHTML("afterbegin", '<div class="agent-made-pictures" hidden></div><div id="agentAnswerBody" style="line-height:26.35px"></div>');
    const body = app.document.getElementById("agentAnswerBody");
    const picture = body.previousElementSibling;
    app.window.innerWidth = 320;
    app.grow(0);
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    picture.hidden = false;
    app.grow(0);
    expect(app.document.documentElement.scrollHeight).toBe(3280);
    expect(body.childNodes).toHaveLength(0);
    app.scroll(2480);
    body.textContent = "The first sentence.";
    app.grow(79);
    expect(app.document.documentElement.scrollHeight).toBe(3280);
    app.grow(27);
    expect(app.document.documentElement.scrollHeight).toBe(3306);
    app.dom.window.close();
  });

  it("does not keep extra picture space on desktop or after a stop", () => {
    const app = boot({ executing: true });
    app.document.querySelector(".container").insertAdjacentHTML("afterbegin",
      '<div class="agent-made-pictures"></div><div id="agentAnswerBody" style="line-height:27px"></div>');
    app.window.innerWidth = 1024;
    app.grow(0);
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    app.window.innerWidth = 320;
    app.grow(0);
    expect(app.document.documentElement.scrollHeight).toBe(3281);
    app.stop();
    app.grow(0);
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    app.dom.window.close();
  });

  it.each(["fold", "one of two", "last", "stop"])("keeps the end still before the first picture caption: %s", action => {
    const app = boot({ executing: true });
    app.window.innerWidth = 320;
    const main = app.document.querySelector(".container");
    main.insertAdjacentHTML("afterbegin", '<div class="agent-made-pictures"></div><div id="agentAnswerBody" style="line-height:26.35px"></div>');
    const slot = main.querySelector(".agent-made-pictures");
    let height = action === "one of two" ? 400 : 200;
    slot.getClientRects = () => height ? [{}] : [];
    slot.getBoundingClientRect = () => ({ top: 100, bottom: 100 + height, height });
    app.grow(0);
    app.scroll(2480);
    if (action === "fold") app.grow(-30);
    else if (action === "stop") { app.stop(); app.grow(0); }
    else {
      app.window.App.chatScroll.letGo(slot, () => {
        height -= 200;
        slot.hidden = !height;
      });
      app.grow(-200);
    }
    app.tick();
    expect(app.document.documentElement.scrollHeight).toBe(3280);
    app.scroll(0);
    app.tick();
    expect(app.document.documentElement.scrollHeight).toBeLessThan(3280);
    app.dom.window.close();
  });

  it("stands still while the told work folds away over a finished answer", () => {
    const app = boot({ executing: true, askAt: 2500 });
    const main = app.document.querySelector(".container");
    main.insertAdjacentHTML("afterbegin", '<div id="told"></div>');
    let told = 2700;
    main.querySelector("#told").getBoundingClientRect = () => ({ top: 2100 - app.window.scrollY, bottom: told - app.window.scrollY });
    app.scroll(1900);
    app.window.App.chatScroll.sent?.();
    app.tick();
    expect(app.window.scrollY).toBe(2400);
    app.stop();
    app.window.App.chatScroll.foldAbove(main.querySelector("#told"), () => { told -= 150; });
    // A margin still has the lines' whole height in the first frame, and the finished answer brings its actions.
    app.grow(30);
    for (let gone = 0; gone < 150; gone += 15) {
      app.grow(-15);
      app.tick(1);
      expect(app.window.scrollY).toBe(2400);
      expect(app.document.documentElement.scrollHeight).toBeGreaterThanOrEqual(3200);
    }
    app.tick();
    expect(app.window.scrollY).toBe(2400);
    app.dom.window.close();
  });

  it("holds the outside margins when a picture disappears with its first sentence already visible", () => {
    const app = boot({ executing: true });
    app.window.innerWidth = 390;
    const main = app.document.querySelector(".container");
    main.insertAdjacentHTML("afterbegin", '<div class="agent-made-pictures" style="margin:4px 0 14px"></div><div id="agentAnswerBody">Text</div>');
    const slot = main.querySelector(".agent-made-pictures");
    slot.getClientRects = () => slot.hidden ? [] : [{}];
    slot.getBoundingClientRect = () => ({ top: 42, bottom: 584, height: 542 });
    app.grow(0);
    app.scroll(2400);
    // The status line folds at the same time as the picture and both margins.
    app.window.App.chatScroll.letGo(slot, () => { slot.hidden = true; });
    app.grow(-542 - 18 - 55);
    app.tick();
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    app.scroll(0);
    app.tick();
    expect(app.document.documentElement.scrollHeight).toBe(2585);
    app.dom.window.close();
  });

  it.each(["finished", "running", "late fold", "reading"])("releases the old plan space when reopening the same chat (%s)", mode => {
    const app = boot({ askAt: 100, executing: true });
    const { chatScroll } = app.window.App;
    app.document.documentElement.classList.add("native-chat");
    const plan = app.document.createElement("div");
    app.document.querySelector(".input-section").append(plan);
    plan.getClientRects = () => plan.hidden ? [] : [{}];
    plan.getBoundingClientRect = () => ({ top: 500, bottom: 800, height: 300 });
    app.scroll(2400);
    app.grow(0);
    const fold = () => {
      chatScroll.letGo(plan, () => { plan.hidden = true; });
      app.grow(-300);
    };
    if (mode !== "late fold") fold();
    if (mode === "finished") app.stop();
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    chatScroll.returnTo(() => mode === "reading" ? 800 : 2400);
    chatScroll.opened();
    if (mode === "late fold") { app.tick(5); fold(); }
    app.tick(45);
    expect(app.document.documentElement.scrollHeight).toBe(2900);
    expect(app.window.scrollY).toBe(mode === "reading" ? 800 : 2100);
    app.dom.window.close();
  });

  // The reviewers finish while the reader types the next question: a row
  // that gets shorter at the end of a long turn pulled the chat down.
  it('absorbs a folded review line until the next run', () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(0);
    expect(floorOf(app)).toBe('max(calc(100dvh - 10px), 3200px)');
    app.scroll(2400);
    app.grow(-30);
    expect(floorOf(app)).toBe('max(calc(100dvh - 10px), 3200px)');
    app.show({ runId: 'two', config: { executionMode: 'agent', agentMode: true } });
    app.grow(0);
    expect(floorOf(app)).toBe('max(calc(100dvh - 10px), 3170px)');
    app.dom.window.close();
  });

  it("compares a shorter run with the height still on screen during resize delivery", () => {
    const app = boot({ executing: true });
    app.grow(0);
    app.show({ runId: "two", config: { executionMode: "agent" } }, null, { rendering: true });
    app.grow(-1800, [{ target: app.document.querySelector(".chat-scroll-reserve") }]);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 3200px)");
    app.tick(1);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 1400px)");
    app.dom.window.close();
  });

  it("releases the height of provisional table text outside ResizeObserver delivery", () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(0);
    app.grow(-44, [{ target: app.document.querySelector(".chat-scroll-reserve") }]);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 3200px)");
    app.tick(1);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 3156px)");
    app.dom.window.close();
  });

  it("does not remeasure a full running column on each scroll or poll while Latest waits", () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(0);
    const measure = vi.spyOn(app.document.querySelector(".container"), "getBoundingClientRect");
    for (let y = 0; y < 1200; y += 20) app.scroll(y);
    expect(measure).not.toHaveBeenCalled();
    expect(app.frames.size).toBe(0);
    app.tick(40);
    expect(app.document.querySelector(".chat-scroll-latest").hidden).toBe(false);
    app.dom.window.close();
  });

  // A reader at the end of a long working turn while the activity above
  // grows: the floor that held a taller moment of the run took the growth
  // into the reserve below, and the text in view moved down.
  it('lets the floor grow with what grows above a reader at the end', () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(60); app.scroll(2460); app.grow(-60);
    expect(floorOf(app)).toBe('max(calc(100dvh - 10px), 3260px)');
    const activity = app.document.createElement('div');
    app.document.querySelector('.container').prepend(activity);
    let bottom = 900;
    activity.getBoundingClientRect = () => ({ bottom: bottom - app.window.scrollY });
    const restore = app.window.App.chatScroll.preserveAbove(activity);
    bottom += 24.8; app.grow(24.8);
    restore();
    expect(app.window.scrollY).toBeCloseTo(2484.8, 3);
    // The window is there now: the next layout keeps the grown floor, down
    // to the layout's unit (1/64px).
    app.grow(0);
    expect(floorOf(app)).toBe('max(calc(100dvh - 10px), 3284.796875px)');
    expect(app.window.scrollY).toBeCloseTo(2484.8, 3);
    app.dom.window.close();
  });

  it("bounds room after a large collapse and releases it once per frame on scroll", () => {
    const app = boot({ askAt: 100, executing: true });
    app.grow(0); app.scroll(2400); app.stop(); app.grow(-1500);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 1764px)");
    const measure = vi.spyOn(app.document.querySelector(".container"), "getBoundingClientRect");
    for (let y = 964; y >= 920; y -= 4) app.scroll(y);
    expect(measure).not.toHaveBeenCalled();
    app.tick(1);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 1720px)");
    app.scroll(200); app.tick(1);
    expect(floorOf(app)).toBe("max(calc(100dvh - 10px), 0px)");
    app.dom.window.close();
  });

  it.each(['agent', 'consensus'])('opens a saved %s conversation at its newest question before the first frame, without a ride', mode => {
    const app = boot({ mode });
    app.saved(); app.window.App.chatScroll.opened();
    // Written at once, as one instant scroll: no frame shows the top first.
    expect(app.window.scrollY).toBe(2000);
    expect(app.window.scrollTo).toHaveBeenCalledTimes(1);
    expect(app.window.scrollTo.mock.calls[0][0].behavior).toBe('instant');
    // More content below (late layout) does not pull it to the end.
    app.grow(500); app.tick(4);
    expect(app.window.scrollY).toBe(2000);
    // The question settling a little is followed while the view settles ...
    app.moveAsk(2060); app.tick(4);
    expect(app.window.scrollY).toBe(2060);
    expect(app.window.scrollTo.mock.calls.every(([value]) => value.behavior === 'instant')).toBe(true);
    // ... and never after it.
    app.tick(40); app.moveAsk(2300); app.tick();
    expect(app.window.scrollY).toBe(2060);
    // The reader takes over at once; another view or account writes nothing.
    app.scroll(0); app.moveAsk(2000); app.window.App.chatScroll.opened(); app.wheel(); app.moveAsk(2100); app.tick();
    expect(app.window.scrollY).toBe(2000);
    app.scroll(0); app.window.scrollTo.mockClear();
    app.saved('different'); app.window.App.runRegistry.isAuthCurrent = () => false; app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.dom.window.close();
  });

  it('opens a short chat with its question below the header, not cut off at the end', () => {
    // A phone: the question sits right under the column's top padding.
    const app = boot({ askAt: 88 });
    app.document.querySelector('.container').style.paddingTop = '46px';
    app.document.getElementById('threadAsk').style.marginTop = '10px';
    app.document.querySelector('.container').getBoundingClientRect = () => ({ top: 32 - app.window.scrollY, bottom: 3200 - app.window.scrollY });
    app.saved(); app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(0);
    app.dom.window.close();
  });

  it("returns an opened chat to a given place once, held while it settles, with no ride (Apple-Audit B7)", () => {
    const app = boot();
    let place = 1234;
    app.saved();
    app.window.App.chatScroll.returnTo(() => place);
    app.window.App.chatScroll.opened();
    // At once, not glided there from the top.
    expect(app.window.scrollY).toBe(1234);
    expect(app.window.scrollTo.mock.calls.map(([options]) => options.top)).toEqual([1234]);
    // Late layout moves the place: the next frames follow it.
    place = 1300; app.tick(3);
    expect(app.window.scrollY).toBe(1300);
    app.tick();
    // The next opened chat stands at its newest question again.
    app.scroll(0); app.saved('other'); app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(2000);
    app.dom.window.close();
  });

  it.each([false, true])("keeps a slow search jump out of the next chat (already settling: %s)", started => {
    const app = boot();
    const scroll = app.window.App.chatScroll;
    const where = vi.fn(() => 1234);
    app.saved("rome");
    scroll.returnTo(where, "rome");
    if (started) {
      scroll.opened();
      expect(app.window.scrollY).toBe(1234);
      where.mockClear();
    }
    app.window.App.readingPlace = { take: () => () => 700 };
    app.saved("tax");
    scroll.opened();
    app.tick();
    expect(where).not.toHaveBeenCalled();
    expect(app.window.scrollY).toBe(700);
    app.dom.window.close();
  });

  it("opens a chat where it was being read, unless a search hit asks for another place", () => {
    const app = boot();
    const places = [() => 700, () => 700];
    app.window.App.readingPlace = { take: () => places.shift() || null };
    app.saved(); app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(700);
    app.window.App.chatScroll.returnTo(() => 1234);
    app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(1234);
    app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(2000);
    app.dom.window.close();
  });

  it("opens a chat at the end of an answer that is still being written, and goes on with it", () => {
    const app = boot({ executing: true });
    app.window.App.chatScroll.opened();
    expect(app.window.scrollY).toBe(2400);
    app.grow(300); app.tick();
    expect(app.window.scrollY).toBe(2700);
    app.grow(300); app.tick();
    expect(app.window.scrollY).toBe(3000);
    app.dom.window.close();
  });

  const reloaded = { runId: "again", basis: { bookmarkId: "saved" }, metadata: { resumed: true }, config: { executionMode: "agent", agentMode: true } };
  it.each([[null, 3000], [1500, 1500]])("after a reload the answer that is picked up again takes the chat to its end, or to where it was read: %s", (read, stands) => {
    const app = boot({ executing: true });
    app.window.App.readingPlace = { take: ({ running }) => (running && read !== null ? () => read : null) };
    app.saved();
    app.window.App.chatScroll.opened({ running: true });
    expect(app.window.scrollY).toBe(read ?? 2400);
    app.tick();
    // The run draws the chat's end anew. The registry names it before the page
    // is drawn: nothing belongs to the page in between.
    app.show(reloaded, () => app.window.dispatchEvent(new app.window.CustomEvent("consensio:run-registry-change")));
    app.grow(300, []); app.tick();
    app.grow(300, []); app.tick();
    expect(app.window.scrollY).toBe(stands);
    app.dom.window.close();
  });

  // The chat is drawn before its computer says that an answer is running.
  it.each([[100, 3000], [20000, 2000]])("an answer picked up right after a chat was opened takes it to its end, a later one does not: %s ms", (wait, stands) => {
    const app = boot({ executing: true });
    app.saved();
    app.window.App.chatScroll.opened({ unasked: true, running: false });
    expect(app.window.scrollY).toBe(2000);
    app.tick(); app.stall(wait);
    app.show(reloaded); app.grow(300, []); app.tick();
    app.grow(300, []); app.tick();
    expect(app.window.scrollY).toBe(stands);
    app.dom.window.close();
  });

  it("puts an opening chat back in its place before what came late is painted", () => {
    const app = boot({ desktop: true, executing: true });
    app.window.App.chatScroll.opened();
    app.tick(3);
    expect(app.window.scrollY).toBe(2400);
    app.grow(27, []);
    expect(app.window.scrollY).toBe(2427);
    app.dom.window.close();
  });

  it("a page reloaded during an answer stands at the end before anything says that it goes on", () => {
    const app = boot({ executing: true });
    let was = true;
    app.window.App.readingPlace = { wasWriting: () => was, take: () => { was = false; return null; } };
    app.saved();
    app.window.App.chatScroll.opened({ unasked: true });
    expect(app.window.scrollY).toBe(2400);
    app.window.App.chatScroll.opened({ unasked: true });
    expect(app.window.scrollY).toBe(2400);
    app.dom.window.close();
  });

  it("leaves whoever scrolled up before the answer was picked up again", () => {
    const app = boot({ executing: true });
    app.saved();
    app.window.App.chatScroll.opened({ running: true });
    app.tick(); app.wheel(); app.scroll(900);
    app.show(reloaded); app.grow(300, []); app.tick();
    expect(app.window.scrollY).toBe(900);
    app.dom.window.close();
  });

  // app-update.js loads a new build only while the page is hidden, so the
  // restored chat opens in a hidden page.
  it("returns a chat opened in a hidden page to its place once the page is shown", () => {
    const app = boot();
    let hidden = true;
    Object.defineProperty(app.document, "hidden", { configurable: true, get: () => hidden });
    app.saved();
    app.window.App.chatScroll.returnTo(() => 1234);
    app.window.App.chatScroll.opened();
    app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    hidden = false;
    app.document.dispatchEvent(new app.window.Event("visibilitychange"));
    expect(app.window.scrollY).toBe(1234);
    app.tick();
    // Once: the next chat stands at its newest question.
    app.scroll(0); app.saved("other"); app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(2000);
    // Shown again, nothing is opened a second time.
    app.scroll(500); app.window.scrollTo.mockClear();
    app.document.dispatchEvent(new app.window.Event("visibilitychange"));
    app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.dom.window.close();
  });

  it("does not move Tasks when the run behind it goes on writing", () => {
    const app = boot({ askAt: 100, executing: true });
    app.window.App.chatScroll.latest();
    app.tick();
    app.window.scrollTo.mockClear();
    app.grow(300); app.tick();
    expect(app.window.scrollTo).toHaveBeenCalled();
    app.document.body.classList.add("is-watch-view");
    app.window.scrollTo.mockClear();
    app.grow(300); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.dom.window.close();
  });

  // It got its answer by itself, or loaded on under the page opened after it.
  it("opens a chat behind Watches or Tasks once it is shown, and leaves the page and the menu alone", () => {
    const app = boot();
    const { body } = app.document;
    const shown = restored => app.window.dispatchEvent(new app.window.CustomEvent("consensio:view-changed", { detail: { page: "", restored } }));
    body.insertAdjacentHTML("beforeend", '<aside class="sidebar active"></aside><button id="sidebarToggleInner"></button>');
    const menu = vi.fn();
    app.document.getElementById("sidebarToggleInner").addEventListener("click", menu);
    app.window.innerWidth = 390;
    body.classList.add("is-watch-view");
    app.saved();
    app.window.App.chatScroll.opened({ unasked: true });
    app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    body.classList.remove("is-watch-view");
    shown(true);
    expect(app.window.scrollY).toBe(2000);
    expect(menu).not.toHaveBeenCalled();
    // Whoever left the page for another chat opens that one.
    body.classList.add("is-watch-view");
    app.saved("other"); app.window.App.chatScroll.opened({ unasked: true });
    app.tick(); app.scroll(100);
    body.classList.remove("is-watch-view");
    shown(false); shown(true);
    expect(app.window.scrollY).toBe(100);
    app.dom.window.close();
  });

  it("takes no text down when the line about the check goes from under a finished answer", () => {
    const app = boot();
    const answer = app.document.createElement("section");
    answer.id = "agentAnswer";
    answer.innerHTML = '<span class="agent-review-status" data-state="running"></span>';
    app.document.querySelector(".container").prepend(answer);
    app.grow(0);
    app.scroll(2400); app.tick();
    answer.firstChild.dataset.state = "completed";
    app.grow(-29); app.tick();
    expect(app.document.documentElement.scrollHeight).toBe(3200);
    // Nobody who scrolls up finds it there again.
    app.scroll(1000); app.tick();
    expect(app.document.documentElement.scrollHeight).toBe(3171);
    app.dom.window.close();
  });

  it("does not measure both fixed edges throughout the wait for Latest", () => {
    const app = boot();
    const header = app.document.createElement("header");
    header.className = "app-mobile-header";
    header.getClientRects = () => [{}];
    header.getBoundingClientRect = vi.fn(() => ({ bottom: 56 }));
    app.document.body.prepend(header);
    const composer = app.document.querySelector(".input-section");
    composer.getBoundingClientRect = () => ({ top: 400 });
    app.scroll(2400);
    app.scroll(1000);
    for (let i = 1; i < 30; i++) { app.scroll(1000 - 20 * i); app.tick(1); }
    expect(header.getBoundingClientRect).toHaveBeenCalledTimes(1);
    app.tick(4);
    expect(header.getBoundingClientRect).toHaveBeenCalledTimes(2);
    expect(app.document.querySelector(".chat-scroll-latest").hidden).toBe(false);
    app.dom.window.close();
  });

  it("leaves fixed phone controls alone while coasting, but checks their clearance on resize", () => {
    const app = boot();
    app.document.documentElement.classList.add("native-chat");
    const header = app.document.createElement("header");
    header.className = "app-mobile-header";
    header.getClientRects = vi.fn(() => [{}]);
    header.getBoundingClientRect = () => ({ bottom: 56 });
    app.document.body.prepend(header);
    const composer = app.document.querySelector(".input-section");
    const button = app.document.querySelector(".chat-scroll-latest");
    composer.getBoundingClientRect = () => ({ top: 400 });
    app.scroll(1800);
    app.tick();
    expect(button.hidden).toBe(false);
    header.getClientRects.mockClear();
    for (let i = 1; i < 40; i++) app.scroll(1800 - 20 * i);
    expect(header.getClientRects).not.toHaveBeenCalled();
    composer.getBoundingClientRect = () => ({ top: 76 });
    app.grow(0);
    expect(button.hidden).toBe(true);
    app.dom.window.close();
  });

  it("keeps Latest message off the header when a question fills the phone", () => {
    const app = boot();
    const header = app.document.createElement("header");
    header.className = "app-mobile-header";
    header.getClientRects = () => [{}];
    header.getBoundingClientRect = () => ({ bottom: 56 });
    app.document.body.prepend(header);
    const composer = app.document.querySelector(".input-section"), button = app.document.querySelector(".chat-scroll-latest");
    let top = 400;
    composer.getBoundingClientRect = () => ({ top });
    app.scroll(500); app.tick();
    expect(button.hidden).toBe(false);
    top = 76;
    app.window.App.chatScroll.changed(); app.tick();
    expect(button.hidden).toBe(true);
    top = 400;
    app.window.App.chatScroll.changed(); app.tick();
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  it("comes sooner while what can be done after a failure stands under the field", () => {
    const app = boot();
    const button = app.document.querySelector(".chat-scroll-latest"), composer = app.document.querySelector(".input-section");
    composer.getBoundingClientRect = () => ({ top: 400 });
    composer.insertAdjacentHTML("beforebegin", '<div id="agentPlanCard"><button>Continue at 14:00</button></div>');
    const card = app.document.getElementById("agentPlanCard"), step = card.firstChild;
    step.getClientRects = () => [{}];
    step.getBoundingClientRect = () => ({ bottom: 2780 - app.window.scrollY });
    app.scroll(2340); app.tick(40);
    expect(button.hidden).toBe(false);
    // In view, or gone with the next message: as everywhere else.
    app.scroll(2390); app.tick(40);
    expect(button.hidden).toBe(true);
    card.hidden = true;
    app.scroll(2340); app.tick(40);
    expect(button.hidden).toBe(true);
    app.dom.window.close();
  });

  // Over the keyboard it stood on "Cancel" of a comment on a changed line.
  it("leaves the place to a field in the conversation while somebody writes there", () => {
    const app = boot();
    const button = app.document.querySelector(".chat-scroll-latest");
    const own = app.document.getElementById("questionInput");
    const note = app.document.createElement("textarea");
    app.document.querySelector(".container").prepend(note);
    app.scroll(500); app.tick();
    expect(button.hidden).toBe(false);
    note.focus(); app.tick();
    expect(button.hidden).toBe(true);
    note.blur(); app.tick();
    expect(button.hidden).toBe(false);
    own.focus(); app.tick();
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  // It went for the marked words and came back only with the next scroll.
  it("shows the way to the end again once the marked words are let go", () => {
    const app = boot();
    const button = app.document.querySelector(".chat-scroll-latest");
    const mark = isCollapsed => {
      app.window.getSelection = () => ({ isCollapsed });
      app.document.dispatchEvent(new app.window.Event("selectionchange")); app.tick();
    };
    app.scroll(500); app.tick();
    mark(false);
    expect(button.hidden).toBe(true);
    mark(true);
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  function visibility(app) {
    let hidden = false;
    Object.defineProperty(app.document, "hidden", { configurable: true, get: () => hidden });
    return value => { hidden = value; app.document.dispatchEvent(new app.window.Event("visibilitychange")); };
  }

  // The approval's card comes over a phone that is locked.
  it("returns to the live end when the page is shown again, unless the reader left it", () => {
    for (const [name, leave, back] of [["sent", () => {}, 2900], ["read on", app => app.wheel(), 2400]]) {
      const app = boot({ askAt: 2700, executing: true });
      const turn = visibility(app);
      app.window.App.chatScroll.sent();
      app.tick(60);
      expect(app.window.scrollY, name).toBe(2400);
      leave(app);
      turn(true);
      app.grow(500);
      app.tick();
      expect(app.window.scrollY, name).toBe(2400);
      turn(false);
      expect(app.window.scrollY, name).toBe(back);
      app.tick();
      expect(app.window.scrollY, name).toBe(back);
      app.dom.window.close();
    }
  });

  it.each([[null, 2900], [1500, 1500]])("keeps the opening destination when locked before layout settles: %s", (read, expected) => {
    const app = boot({ executing: true });
    const hide = visibility(app);
    if (read !== null) app.window.App.chatScroll.returnTo(() => read);
    app.window.App.chatScroll.opened({ running: true });
    expect(app.window.scrollY).toBe(read ?? 2400);
    hide(true); app.grow(500); app.tick();
    hide(false); app.tick();
    expect(app.window.scrollY).toBe(expected);
    app.dom.window.close();
  });

  it.each(["web", "native"])("resumes a live Latest jump after unlocking, including mid-flight (%s)", surface => {
    const app = boot({ executing: true });
    const hide = visibility(app);
    app.window.App.chatScroll.sent(); app.tick();
    app.wheel(); app.scroll(1400); app.tick(60);
    if (surface === "native") {
      app.document.documentElement.classList.add("native-chat");
      app.window.App.chatScroll.latest();
      app.tick(2);
      expect(app.window.scrollY).toBeLessThan(2400);
    } else {
      app.document.querySelector(".chat-scroll-latest").click(); app.tick();
      expect(app.window.scrollY).toBe(2400);
    }
    hide(true); app.grow(500); app.tick();
    // The system's ride goes on to where it was bound, no further.
    expect(app.window.scrollY).toBe(2400);
    hide(false);
    app.tick(surface === "native" ? 25 : 0);
    expect(app.window.scrollY).toBe(2900);
    app.grow(100); app.tick();
    expect(app.window.scrollY).toBe(3000);
  });

  it.each(["scroll up", "selection", "different run", "finished"])("leaves Latest alone after %s", reason => {
    const { app } = followed();
    const hide = visibility(app);
    if (reason === "scroll up") { app.wheel(); app.scroll(1400); }
    if (reason === "finished") app.stop();
    const held = app.window.scrollY;
    hide(true);
    if (reason === "different run") app.show({ runId: "another", config: { agentMode: true } });
    if (reason === "selection") app.window.getSelection = () => ({ isCollapsed: false });
    app.grow(500); hide(false); app.tick();
    expect(app.window.scrollY).toBe(held);
    expect(app.document.body.classList.contains("chat-scroll-attached")).toBe(false);
  });

  it("does not carry a place it could not return to over to the next chat", () => {
    const app = boot();
    app.saved();
    app.window.App.chatScroll.returnTo(() => 1234);
    // The reader covers the page: this opening writes nothing.
    app.document.body.classList.add("answer-reader-modal");
    app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.document.body.classList.remove("answer-reader-modal");
    app.saved("other"); app.window.App.chatScroll.opened(); app.tick();
    expect(app.window.scrollY).toBe(2000);
    app.dom.window.close();
  });

  it("offers a keyboard usable return to the latest message that jumps once", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick();
    const button = app.document.querySelector(".chat-scroll-latest");
    // It comes once the end stays out of reach for half a second (live lines
    // that grew and folded made it flash), not in the jump's frames.
    expect(button.hidden).toBe(true);
    app.tick();
    expect(button.hidden).toBe(false); // 2000 of 2400: more than the near-end band.
    app.grow(1000);
    expect(button.hidden).toBe(false);
    button.click(); app.tick();
    expect(app.window.scrollY).toBe(3400);
    expect(app.document.activeElement.id).toBe("questionInput");
    expect(button.hidden).toBe(true);
    app.grow(500); app.tick();
    expect(app.window.scrollY).toBe(3400);
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  it("does not flash Latest message while live lines grow and fold back", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick(80);
    const button = app.document.querySelector(".chat-scroll-latest");
    button.click(); app.tick(80);
    expect(button.hidden).toBe(true);
    // A few live lines push the end out of reach and fold again within a moment.
    app.grow(300); app.tick(10);
    expect(button.hidden).toBe(true);
    app.grow(-300); app.tick(80);
    expect(button.hidden).toBe(true);
    // Out of reach for good: then it comes.
    app.grow(300); app.tick(40);
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  it("waits for Latest message without a frame loop while the end is just out of reach", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick(80);
    const button = app.document.querySelector(".chat-scroll-latest");
    button.click(); app.tick(80);
    expect(button.hidden).toBe(true);
    // 120px above the end: past the near-end band, not far enough for the
    // button. Idle, no frame stays scheduled (one per frame made 3750 in a
    // minute).
    app.scroll(2280); app.tick(80);
    expect(button.hidden).toBe(true);
    expect(app.frames.size).toBe(0);
    // Further up, the button comes as before.
    app.scroll(2000); app.tick(40);
    expect(button.hidden).toBe(false);
    app.dom.window.close();
  });

  it("keeps the Latest message jump on the end it was pressed for while text streams in", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick();
    app.grow(1000);
    app.document.querySelector(".chat-scroll-latest").click(); app.tick(8);
    app.grow(1800); app.tick();
    expect(app.window.scrollY).toBe(3400);
    app.dom.window.close();
  });

  it.each(["agent", "consensus"])("follows a new %s answer once, then respects reading until the next turn", mode => {
    const app = boot({ mode, executing: true, askAt: 0 });
    const { chatScroll, runRegistry } = app.window.App;
    const reply = runRegistry.visible().consensus = { streamText: "" };
    chatScroll.sent(); app.tick();
    expect(app.window.scrollY).toBe(2400);
    app.wheel(); app.scroll(400);
    app.grow(100); app.tick();
    expect(app.window.scrollY).toBe(400);
    reply.streamText = "First words";
    app.grow(200); app.tick();
    expect(app.window.scrollY).toBe(2700);
    app.wheel(); app.scroll(500);
    reply.streamText += " and more";
    app.grow(700); app.tick();
    expect(app.window.scrollY).toBe(500);
    app.show({ runId: "two", config: { executionMode: mode, agentMode: true } });
    chatScroll.sent(); app.tick();
    expect(app.window.scrollY).toBe(3400);
    app.grow(1200); app.tick(80);
    expect(app.window.scrollY).toBe(4600);
    app.dom.window.close();
  });

  // The reader can also choose to follow again in the middle of the reply.
  const followed = () => {
    const app = boot({ executing: true });
    const end = () => app.document.documentElement.scrollHeight - 800;
    const attached = () => app.document.body.classList.contains("chat-scroll-attached");
    app.window.App.revealSentMessage(); app.tick();
    app.wheel();
    app.grow(1000); app.tick();
    const button = app.document.querySelector(".chat-scroll-latest");
    expect(button.hidden).toBe(false);
    button.click(); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    return { app, end, attached, button };
  };

  it("keeps an activity opened without a pointer or a key under the reader", () => {
    const { app, attached } = followed();
    const activity = app.document.createElement("details");
    activity.innerHTML = "<summary>Steps</summary>";
    app.document.querySelector(".container").prepend(activity);
    const before = app.window.scrollY;
    activity.querySelector("summary").click();
    app.grow(380);
    app.tick();
    expect(attached()).toBe(false);
    expect(app.window.scrollY).toBe(before);
    app.dom.window.close();
  });

  it.each([true, false])("preserves the reader's follow choice through a modal (following = %s)", following => {
    const { app, end, attached } = followed();
    if (!following) { app.wheel(-300); app.scroll(end() - 500); }
    const before = app.window.scrollY;
    const dialog = app.document.createElement("dialog");
    app.document.body.append(dialog);
    dialog.open = true;
    dialog.dispatchEvent(new app.window.KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
    app.grow(700); app.tick();
    expect(app.window.scrollY).toBe(before);
    dialog.open = false;
    dialog.dispatchEvent(new app.window.Event("close"));
    app.tick();
    expect([app.window.scrollY, attached()]).toEqual([following ? end() : before, following]);
    app.dom.window.close();
  });

  it("fits a live answer to the new viewport immediately unless the reader left the end", () => {
    const { app, end, attached } = followed();
    const resize = height => {
      app.window.innerHeight = height;
      app.window.dispatchEvent(new app.window.Event("resize"));
    };
    resize(550);
    expect(app.window.scrollY).toBe(end() + 250);
    app.tick();
    expect(attached()).toBe(true);
    app.wheel(-300); app.scroll(end() - 500);
    resize(420);
    app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end() - 500, false]);
    app.dom.window.close();
  });

  it("keeps following when WebKit scrolls between the two resize events", () => {
    const { app, end, attached } = followed();
    app.window.innerWidth = 390;
    app.window.innerHeight = 844;
    app.grow(700);
    app.window.visualViewport.dispatchEvent(new app.window.Event("resize"));
    app.window.dispatchEvent(new app.window.Event("scroll"));
    expect(app.window.scrollY).toBe(end() - 44);
    app.window.dispatchEvent(new app.window.Event("resize"));
    app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end() - 44, true]);
    app.dom.window.close();
  });

  it("stays at the end of an answer still written once Latest message was pressed, until the reader scrolls up", () => {
    const { app, end, attached, button } = followed();
    // A new line: the window goes with it over a few frames, never past the end.
    app.grow(26); app.tick(1);
    expect(app.window.scrollY).toBeGreaterThan(end() - 26);
    expect(app.window.scrollY).toBeLessThan(end());
    app.tick();
    expect(app.window.scrollY).toBe(end());
    app.grow(900); app.tick(80);
    expect([app.window.scrollY, button.hidden]).toEqual([end(), true]);
    // The reader takes the page back; the way to the end is offered again.
    app.wheel();
    const held = app.window.scrollY;
    app.grow(400); app.tick(80);
    expect([app.window.scrollY, attached(), button.hidden]).toEqual([held, false, false]);
    app.dom.window.close();
  });

  it("follows in one step with reduced motion", () => {
    const app = boot({ executing: true, reduced: true });
    app.window.App.revealSentMessage(); app.tick();
    app.grow(1000); app.tick();
    app.document.querySelector(".chat-scroll-latest").click(); app.tick();
    app.grow(600); app.tick(1);
    expect(app.window.scrollY).toBe(app.document.documentElement.scrollHeight - 800);
    app.dom.window.close();
  });

  it("lets go of the end a moment after the run is over", () => {
    const { app, end, attached } = followed();
    // The row under the answer comes a moment after the run: still followed.
    app.stop();
    app.grow(52); app.tick(30);
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    app.tick(100);
    expect(attached()).toBe(false);
    const held = app.window.scrollY;
    app.grow(300); app.tick(80);
    expect(app.window.scrollY).toBe(held);
    app.dom.window.close();
  });

  it("pauses for a scroll up and what opens, not for a click, typing or a scroll down", () => {
    const key = (app, name, target = app.window) => target.dispatchEvent(new app.window.KeyboardEvent("keydown", { key: name, bubbles: true }));
    const press = (app, target) => target.dispatchEvent(new app.window.Event("pointerdown", { bubbles: true }));
    const inside = (app, html) => {
      app.document.querySelector(".container").insertAdjacentHTML("afterbegin", html);
      return app.document.querySelector(".container").firstChild;
    };
    const signs = {
      "a wheel up": app => app.wheel(),
      "Page Up": app => key(app, "PageUp"),
      "a comment in the conversation": app => key(app, "a", inside(app, "<textarea></textarea>")),
      "steps that open": app => press(app, inside(app, "<details><summary>Steps</summary></details>").firstChild),
      "the scrollbar's handle": app => app.scroll(app.window.scrollY - 300),
      "a touch": app => app.window.dispatchEvent(new app.window.Event("touchstart")),
      "the next message": app => { app.window.App.revealSentMessage(); },
    };
    for (const [name, sign] of Object.entries(signs)) {
      const { app, attached } = followed();
      sign(app);
      expect(attached(), name).toBe(false);
      app.dom.window.close();
    }
    const goesOn = {
      "a modifier": app => key(app, "Shift"),
      "a wheel down": app => app.wheel(100),
      "a click on the page": app => press(app, app.document.body),
      "the next message being typed": app => key(app, "a", app.document.getElementById("questionInput")),
      "the native field": app => app.window.App.chatScroll.writing(),
      "a tap": app => ["touchstart", "touchend"].forEach(name => app.window.dispatchEvent(new app.window.Event(name))),
      "a wheel up inside an output": app => {
        const output = inside(app, "<pre>Output</pre>");
        output.scrollTop = 40;
        output.dispatchEvent(new app.window.WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      },
    };
    for (const [name, sign] of Object.entries(goesOn)) {
      const { app, end, attached } = followed();
      sign(app);
      app.grow(200); app.tick();
      expect([app.window.scrollY, attached()], name).toEqual([end(), true]);
      app.dom.window.close();
    }
  });

  it("follows again once the reader is back at the end of an answer still written", () => {
    const ways = {
      wheel: [app => app.wheel(-300), app => app.wheel(300)],
      scrollbar: [() => {}, () => {}],
      finger: [app => app.window.dispatchEvent(new app.window.Event("touchstart")), app => {
        app.window.dispatchEvent(new app.window.Event("touchmove"));
        app.window.dispatchEvent(new app.window.Event("touchend"));
      }],
    };
    for (const [name, [up, down]] of Object.entries(ways)) {
      const { app, end, attached } = followed();
      up(app); app.scroll(end() - 600);
      app.grow(300); app.tick();
      expect([app.window.scrollY, attached()], name).toEqual([end() - 900, false]);
      // On the way down, short of the end: still the reader's.
      down(app); app.scroll(end() - 200); app.tick();
      expect([app.window.scrollY, attached()], name).toEqual([end() - 200, false]);
      app.scroll(end());
      app.grow(400); app.tick();
      expect([app.window.scrollY, attached()], name).toEqual([end(), true]);
      app.dom.window.close();
    }
  });

  // A tunnel on the train: what was written in it comes in one go. The page ran
  // through all of it to the end, past lines nobody had read.
  function answered(app, tops) {
    const body = app.document.createElement("div");
    body.id = "agentAnswerBody"; body.style.lineHeight = "24px";
    app.document.getElementById("threadAsk").after(body);
    const blocks = tops.map(() => body.appendChild(app.document.createElement("p")));
    const at = { shift: 0, bottom: 0 };
    blocks.forEach((block, index) => {
      block.getClientRects = () => [{}];
      block.getBoundingClientRect = () => ({ top: tops[index] + at.shift - app.window.scrollY });
    });
    body.getBoundingClientRect = () => ({ bottom: at.bottom + at.shift - app.window.scrollY });
    return at;
  }
  it.each([[false], [true]])("keeps the last line read in view when a missed stretch comes at once, and leads on from there (reduced motion: %s)", reduced => {
    const { app, end, attached } = followed({ reduced });
    const at = answered(app, [2100, end() + 500]);
    at.bottom = end() + 800;
    const last = at.bottom;
    const landed = app.window.App.chatScroll.missed();
    app.grow(3000); landed();
    const steps = [app.window.scrollY];
    for (let i = 0; i < 60; i++) { app.tick(1); steps.push(app.window.scrollY); }
    // Two lines of what was read stand over the new ones.
    expect(app.window.scrollY).toBe(last - 48);
    expect(steps.every((y, i) => !i || y >= steps[i - 1])).toBe(true);
    expect(attached()).toBe(false);
    // The answer writes on below, and nothing moves under the reader.
    app.grow(500); app.tick();
    expect(app.window.scrollY).toBe(last - 48);
    expect(app.document.querySelector(".chat-scroll-latest").hidden).toBe(false);
    app.document.querySelector(".chat-scroll-latest").click(); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    app.dom.window.close();
  });

  it("follows a missed stretch that leaves the last line in view, and leaves whoever reads further up", () => {
    const { app, end, attached } = followed();
    answered(app, [2100]).bottom = end() + 800;
    let landed = app.window.App.chatScroll.missed();
    app.grow(400); landed(); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    // Taken over between the two: the reader's.
    landed = app.window.App.chatScroll.missed();
    app.wheel(-300); app.scroll(end() - 600);
    const y = app.window.scrollY;
    app.grow(3000); landed(); app.tick();
    expect(app.window.scrollY).toBe(y);
    expect(app.window.App.chatScroll.missed()).toBeNull();
    app.dom.window.close();
  });

  it("starts at the question where the whole answer was missed, and counts from its block when lines above it go", () => {
    const first = followed();
    const question = first.end() + 300;
    let landed = first.app.window.App.chatScroll.missed();
    first.app.moveAsk(question); first.app.grow(3000); landed(); first.app.tick();
    expect(first.app.window.scrollY).toBe(question);
    first.app.dom.window.close();
    const { app, end } = followed();
    const at = answered(app, [2100, end() + 500]);
    at.bottom = end() + 800;
    const last = at.bottom;
    landed = app.window.App.chatScroll.missed();
    at.shift = -34; app.grow(3000); landed(); app.tick();
    expect(app.window.scrollY).toBe(last - 34 - 48);
    app.dom.window.close();
  });

  // No button says so there: the last lines ran on behind the field unnoticed.
  it("follows from where Latest message would no longer come, not from the last pixels alone", () => {
    const { app, end, attached } = followed();
    app.wheel(-300); app.scroll(end() - 600);
    app.wheel(300); app.scroll(end() - 150);
    app.grow(400); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    app.dom.window.close();
  });

  it("follows whoever scrolls down past words they had selected, and stops for the next selection", () => {
    const { app, end, attached } = followed();
    const select = () => {
      app.window.getSelection = () => ({ isCollapsed: false });
      app.document.dispatchEvent(new app.window.Event("selectionchange")); app.tick();
    };
    select();
    app.grow(400); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end() - 400, false]);
    app.wheel(100); app.scroll(end());
    app.grow(400); app.tick();
    expect([app.window.scrollY, attached()]).toEqual([end(), true]);
    select();
    expect(attached()).toBe(false);
    app.dom.window.close();
  });

  it("does not take a move of the page's own, or a finished answer, for the wish to follow", () => {
    const app = boot({ executing: true });
    app.scroll(500);
    app.scroll(2400);
    app.grow(400); app.tick();
    expect(app.window.scrollY).toBe(2400);
    app.stop();
    app.wheel(100); app.scroll(2800);
    app.grow(400); app.tick();
    expect(app.window.scrollY).toBe(2800);
    app.dom.window.close();
  });

  it("does not follow an answer that is already written", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick();
    app.grow(1000); app.tick();
    app.document.querySelector(".chat-scroll-latest").click(); app.tick();
    expect(app.document.body.classList.contains("chat-scroll-attached")).toBe(false);
    app.dom.window.close();
  });

  it("gives the reader control even before the first frame", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.wheel(); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.window.App.revealSentMessage(); app.tick(4);
    const touch = new app.window.Event("touchstart");
    touch.touches = [{ clientY: 200 }];
    app.window.dispatchEvent(touch);
    const stopped = app.window.scrollY;
    app.tick();
    expect(app.window.scrollY).toBe(stopped);
    expect(stopped).toBeLessThan(2000);
    app.dom.window.close();
  });

  it("cancels on a different run, a cleared view or another account", () => {
    const app = boot();
    app.window.App.revealSentMessage(); app.tick(3);
    app.show({ runId: "two", config: { executionMode: "agent" } });
    app.window.scrollTo.mockClear();
    app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.window.App.revealSentMessage(); app.show(null); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.show({ runId: "three", config: { executionMode: "agent" } });
    app.window.App.revealSentMessage();
    app.window.App.runRegistry.isAuthCurrent = () => false;
    app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.dom.window.close();
  });

  it("respects reduced motion with a single immediate jump", () => {
    const app = boot({ reduced: true });
    app.window.App.revealSentMessage(); app.tick(2);
    expect(app.window.scrollTo).toHaveBeenCalledTimes(1);
    expect(app.window.scrollY).toBe(2000);
    expect(app.window.scrollTo.mock.calls.every(([value]) => value.behavior === "instant")).toBe(true);
    app.window.innerHeight = 500;
    app.window.dispatchEvent(new app.window.Event("resize")); app.tick();
    expect(app.window.scrollTo).toHaveBeenCalledTimes(1);
    app.dom.window.close();
  });

  it("stops for text selection, dialogs and direct comparison", () => {
    const app = boot();
    app.window.App.revealSentMessage();
    app.window.getSelection = () => ({ isCollapsed: false });
    app.document.dispatchEvent(new app.window.Event("selectionchange")); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.window.getSelection = () => ({ isCollapsed: true });
    app.document.body.insertAdjacentHTML("beforeend", "<dialog open>Read this</dialog>");
    app.window.App.revealSentMessage(); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.document.querySelector("dialog").remove();
    app.show({ runId: "direct", config: { agentMode: false } });
    app.window.App.revealSentMessage(); app.tick();
    expect(app.window.scrollTo).not.toHaveBeenCalled();
    app.dom.window.close();
  });
});
