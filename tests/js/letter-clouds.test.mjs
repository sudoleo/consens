import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function fakeContext() {
  const ctx = {
    fillStyle: "#000", globalAlpha: 1, font: "", textBaseline: "", textAlign: "",
    puts: 0, draws: 0, cells: new Map(),
    clearRect() {}, fillText() {}, setTransform() {}, beginPath() {}, fill() {},
    arc() { ctx.dots += 1; }, dots: 0,
    // The glyph a cell shows is its source offset in the glyph atlas.
    drawImage(image, sx, sy, sw, sh, dx, dy) { ctx.draws += 1; if (dx !== undefined) ctx.cells.set(dx + "," + dy, sx); },
    putImageData() { ctx.puts += 1; },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
  };
  return ctx;
}

function boot({ hero = true, reduce = false, hidden = false, canvas = true, watchHidden = true, media = true, dpr = 1, letters, phone = false } = {}) {
  const queue = [];
  const timers = new Map();
  const widthListeners = [];
  const screen = { phone };
  let lastTimer = 0;
  // `letters` sets Settings > Display > Letter animations (user-settings.js).
  const files = letters === undefined ? [] : ["static/js/user-settings.js"];
  const { window, document } = loadScripts([...files, "static/js/letter-clouds.js"], {
    body: `<div class="container"><div class="input-section"><p class="hero-greeting">Hi</p>
      <textarea id="questionInput"></textarea><button id="send">Send</button><div class="dictation-bar" hidden></div></div>
      <div id="empty"></div></div>
      <section class="watch-page"${watchHidden ? " hidden" : ""}></section>`,
    before(window) {
      // The visible part of a cloud can be nearly empty by chance. Keep
      // the same varied pattern when comparing cells across a resize.
      let seed = 41;
      window.Math.random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
      };
      if (hero) window.document.body.classList.add("is-hero");
      if (letters !== undefined) window.localStorage.setItem("consensio.letterAnimations.v1", String(letters));
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
      window.requestAnimationFrame = fn => { queue.push(fn); return queue.length; };
      window.cancelAnimationFrame = () => { queue.length = 0; };
      window.setTimeout = (fn, ms) => { timers.set(++lastTimer, { fn, ms }); return lastTimer; };
      window.clearTimeout = id => { timers.delete(id); };
      if (media) {
        window.matchMedia = query => {
          const width = query.includes("max-width: 640px");
          return {
            get matches() { return width ? screen.phone : reduce && query.includes("reduced-motion"); },
            addEventListener(type, fn) { if (width) widthListeners.push(fn); },
          };
        };
      }
      Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });
      window.HTMLCanvasElement.prototype.getContext = function () {
        if (!canvas) return null;
        return this.__ctx || (this.__ctx = fakeContext());
      };
    },
  });
  const fog = () => document.querySelector(".letter-clouds-fog")?.__ctx;
  const stars = () => document.querySelector(".letter-clouds-stars")?.__ctx;
  return {
    window,
    document,
    queue,
    timers,
    fog,
    stars,
    state: () => window.App.letterClouds.state(),
    frame(ts = 1000) { queue.splice(0).forEach(fn => fn(ts)); },
    tick() { const due = [...timers.values()]; timers.clear(); due.forEach(t => t.fn()); },
    settle: () => new Promise(resolve => setTimeout(resolve, 0)),
    // The window crosses the phone width (640px), as a turned tablet does.
    widen(isPhone) { screen.phone = isPhone; widthListeners.forEach(fn => fn()); },
    press(target) {
      target.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 120, clientY: 90 }));
    },
  };
}

describe("letter clouds", () => {
  it("holds the desktop background still during dictation and resumes after Cancel", async () => {
    const app = boot();
    app.frame();
    const bar = app.document.querySelector(".dictation-bar");
    const fog = app.fog();
    bar.hidden = false;
    await app.settle();
    app.frame();
    expect(app.state()).toMatchObject({ active: true, running: false });
    bar.hidden = true;
    await app.settle();
    expect(app.state()).toMatchObject({ active: true, running: true });
    expect(app.fog()).toBe(fog);
  });

  it("draws on the empty start screen and stops completely once a chat is open", async () => {
    const app = boot();
    expect(app.state()).toMatchObject({ supported: true, active: true, running: true });
    app.frame();
    expect(app.fog().puts).toBeGreaterThan(1);

    app.document.body.classList.remove("is-hero");
    await app.settle();
    expect(app.state()).toMatchObject({ active: false, running: false });
    expect(app.document.querySelector(".letter-clouds").classList.contains("is-off")).toBe(true);
    const puts = app.fog().puts;
    app.frame(2000);
    expect(app.fog().puts).toBe(puts);

    app.document.body.classList.add("is-hero");
    await app.settle();
    expect(app.state()).toMatchObject({ active: true, running: true });
  });

  // On a phone the field docks at the bottom of the start screen and the
  // clouds are gone: no layer, no canvas, no frame, no timer.
  it("builds nothing on a phone, not even on the empty start screen", () => {
    const app = boot({ phone: true });
    expect(app.state()).toMatchObject({ active: false, running: false });
    expect(app.document.querySelector(".letter-clouds, canvas")).toBeNull();
    expect(app.queue).toHaveLength(0);
    expect(app.timers.size).toBe(0);
    app.press(app.document.getElementById("empty"));
    expect(app.state().ripples).toBe(0);
  });

  it("comes once the window grows past a phone and goes when it narrows again", () => {
    const app = boot({ phone: true });
    app.widen(false);
    expect(app.state()).toMatchObject({ supported: true, active: true, running: true });
    app.widen(true);
    expect(app.state()).toMatchObject({ active: false, running: false });
    expect(app.document.querySelector(".letter-clouds").classList.contains("is-off")).toBe(true);
  });

  it("never starts when a chat is already open on load", () => {
    const app = boot({ hero: false });
    expect(app.state()).toMatchObject({ active: false, running: false });
  });

  it("sends a wave only from free space, not from controls or the composer", () => {
    const app = boot();
    app.press(app.document.getElementById("questionInput"));
    app.press(app.document.getElementById("send"));
    app.press(app.document.querySelector(".hero-greeting"));
    expect(app.state().ripples).toBe(0);
    app.press(app.document.getElementById("empty"));
    expect(app.state().ripples).toBeGreaterThan(0);
  });

  // The fog covers the letters in the page's colour and carries the tint of
  // the band; red and blue differ only where the band is.
  it("tints the fog along the band and draws its stars", () => {
    const app = boot();
    let pixels;
    app.fog().putImageData = image => { pixels = image.data.slice(); };
    app.frame(app.window.performance.now() + 9000);
    const tinted = pixels.filter((channel, i) => i % 4 === 0 && channel !== pixels[i + 2]).length;
    expect(tinted).toBeGreaterThan(20);
    expect(tinted).toBeLessThan(pixels.length / 4);
    expect(app.stars().dots).toBeGreaterThan(20);
  });

  it("adds a wave with every click, up to nine, and ends them all", () => {
    const app = boot();
    const clouds = app.window.App.letterClouds;
    clouds.splash(120, 90);
    const first = app.state().ripples;
    expect(first).toBeGreaterThan(1);
    clouds.splash(720, 120);
    expect(app.state().ripples).toBeGreaterThan(first);
    for (let i = 0; i < 6; i++) clouds.splash(300 + i * 40, 200);
    expect(app.state().ripples).toBe(9);
    const start = app.window.performance.now();
    app.frame(start + 400);
    expect(app.queue).toHaveLength(1);
    app.frame(start + 4000);
    expect(app.state().ripples).toBe(0);
    expect(app.queue).toHaveLength(0);
  });

  it("keeps a wave click from selecting text, and only that click", async () => {
    const app = boot();
    const empty = app.document.getElementById("empty");
    const greeting = app.document.querySelector(".hero-greeting");
    const select = target => target.dispatchEvent(new app.window.Event("selectstart", { bubbles: true, cancelable: true }));
    app.press(empty);
    expect(select(empty)).toBe(false);
    empty.dispatchEvent(new app.window.MouseEvent("pointerup", { bubbles: true }));
    expect(select(empty)).toBe(true);

    app.press(greeting);
    expect(select(greeting)).toBe(true);

    app.document.body.classList.remove("is-hero");
    await app.settle();
    app.press(empty);
    expect(select(empty)).toBe(true);
  });

  it("sleeps between calm frames and draws every display frame only during a wave", async () => {
    const app = boot();
    app.frame();
    expect(app.queue).toHaveLength(0);
    expect(app.timers.size).toBe(1);
    expect(app.state().running).toBe(true);
    app.tick();
    expect(app.queue).toHaveLength(1);

    app.press(app.document.getElementById("empty"));
    app.frame();
    expect(app.queue).toHaveLength(1);
    expect(app.timers.size).toBe(0);

    app.document.body.classList.remove("is-hero");
    await app.settle();
    expect(app.state().running).toBe(false);
    expect(app.timers.size).toBe(0);
  });

  it("pauses behind the watch page", async () => {
    const app = boot();
    app.document.querySelector(".watch-page").hidden = false;
    await app.settle();
    expect(app.state().active).toBe(false);
  });

  it("shows still clouds without waves under reduced motion", () => {
    const app = boot({ reduce: true });
    app.frame();
    expect(app.fog().puts).toBeGreaterThan(1);
    expect(app.window.App.letterClouds.splash(100, 100)).toBe(false);
    expect(app.state().running).toBe(false);
  });

  it("shows no clouds while Letter animations are off and follows the switch at once", () => {
    const app = boot({ letters: false });
    expect(app.state()).toMatchObject({ supported: true, active: false, running: false });
    expect(app.document.querySelector(".letter-clouds").classList.contains("is-off")).toBe(true);

    app.window.App.userSettings.set("letter_animations", true);
    expect(app.state()).toMatchObject({ active: true, running: true });
    app.window.App.userSettings.set("letter_animations", false);
    expect(app.state()).toMatchObject({ active: false, running: false });
    expect(app.document.querySelector(".letter-clouds").classList.contains("is-off")).toBe(true);
  });

  it("shows no clouds in Raw HTML and comes back when it is switched off", () => {
    const app = boot({ letters: true });
    app.window.App.userSettings.set("raw_display", true);
    expect(app.state()).toMatchObject({ active: false, running: false });
    app.window.App.userSettings.set("raw_display", false);
    expect(app.state()).toMatchObject({ active: true, running: true });
  });

  it("keeps drifting while only the Streaming animation is off", () => {
    const app = boot({ letters: true });
    app.window.App.userSettings.set("stream_animation", false);
    expect(app.state()).toMatchObject({ active: true, running: true });
  });

  it("does not render while the tab is hidden", () => {
    const app = boot({ hidden: true });
    expect(app.state()).toMatchObject({ active: true, running: false });
  });

  it("skips the animation when reduced motion cannot be checked", () => {
    const app = boot({ media: false });
    expect(app.state()).toMatchObject({ supported: false, active: false });
    expect(app.document.querySelector(".letter-clouds")).toBeNull();
  });

  it("stays out of the page when the browser has no canvas", () => {
    const app = boot({ canvas: false });
    expect(app.state().supported).toBe(false);
    expect(app.document.querySelector(".letter-clouds")).toBeNull();
  });

  // An Android keyboard or a turned phone shuffled every
  // glyph at once, and the hidden layer kept repainting and its ~30 MB of
  // canvas behind every chat.
  function resizeTo(app, width, height) {
    app.window.innerWidth = width;
    app.window.innerHeight = height;
    app.window.dispatchEvent(new app.window.Event("resize"));
  }
  const glyphs = app => app.document.querySelector(".letter-clouds-glyphs");

  it("does not paint the entire grid before a letter can be seen", () => {
    const app = boot({ dpr: 2 });
    const grid = glyphs(app);
    expect(grid.__ctx.draws).toBe(0);
    app.frame(app.window.performance.now() + 9000);
    const cells = Math.ceil(grid.width / 14) * Math.ceil(grid.height / 26);
    expect(grid.__ctx.draws).toBeGreaterThan(0);
    expect(grid.__ctx.draws).toBeLessThan(cells);
  });

  it("keeps the glyphs that are already there when the window changes size", () => {
    // Still clouds do not change random letters between the two frames.
    const app = boot({ reduce: true });
    app.frame();
    const before = new Map(glyphs(app).__ctx.cells);
    glyphs(app).__ctx.cells.clear();
    resizeTo(app, 700, 500);
    app.tick();
    app.frame();
    const after = glyphs(app).__ctx.cells;
    const kept = [...before].filter(([cell]) => after.has(cell));
    expect(kept.length).toBeGreaterThan(100);
    for (const [cell, glyph] of kept) expect(after.get(cell)).toBe(glyph);
  });

  it("does nothing behind a chat when the window changes size and measures again on return", async () => {
    const app = boot();
    app.document.body.classList.remove("is-hero");
    await app.settle();
    const draws = glyphs(app).__ctx.draws;
    resizeTo(app, 700, 500);
    expect(app.timers.size).toBe(0);
    expect(glyphs(app).__ctx.draws).toBe(draws);

    app.document.body.classList.add("is-hero");
    await app.settle();
    expect(glyphs(app).width).toBe(700);
    expect(app.state()).toMatchObject({ active: true, running: true });
  });

  // Capped at 2x, the glyphs were scaled up 1.5 times on a
  // 3x iPhone and looked softer than the text in front of them. The fog stays
  // coarse at every density.
  it("draws the glyphs at the full density of a 3x screen and keeps the fog coarse", () => {
    const app = boot({ dpr: 3 });
    const layerWidth = app.window.innerWidth;
    expect(glyphs(app).width).toBe(Math.round(layerWidth * 3));
    const fog = app.document.querySelector(".letter-clouds-fog");
    expect(fog.width).toBe(Math.ceil(layerWidth / 10) + 1);
    // A denser screen than 3x paints no more than 3x.
    const app4 = boot({ dpr: 4 });
    expect(glyphs(app4).width).toBe(Math.round(app4.window.innerWidth * 3));
  });

  it("frees its canvases once it has faded out behind a chat", async () => {
    const app = boot();
    const layer = app.document.querySelector(".letter-clouds");
    const faded = () => {
      const event = new app.window.Event("transitionend");
      Object.defineProperty(event, "propertyName", { value: "opacity" });
      layer.dispatchEvent(event);
    };
    // Fading in on the start screen keeps everything.
    faded();
    expect(glyphs(app).width).toBeGreaterThan(0);

    app.document.body.classList.remove("is-hero");
    await app.settle();
    faded();
    expect(glyphs(app).width).toBe(0);
    expect(app.document.querySelector(".letter-clouds-fog").width).toBe(0);
    expect(app.document.querySelector(".letter-clouds-stars").width).toBe(0);

    app.document.body.classList.add("is-hero");
    await app.settle();
    expect(glyphs(app).width).toBeGreaterThan(0);
    app.frame();
    expect(app.fog().puts).toBeGreaterThan(1);
  });
});
