import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const RESTING = "is-band-resting";
const CHECKING = { ".cx-claim.is-agent-checking": "agent-checking-sweep", ".agent-correction": "agent-correction-sweep" };

// The browser's part: animations that stop with the class the CSS pauses
// them by, one timeline, and an observer the test reports through.
function boot(markup = `<p><span class="cx-claim is-agent-checking" id="a">A</span>
    <span class="cx-claim is-agent-checking" id="b">B</span></p><p><span class="agent-correction" id="c">C</span></p>`) {
  const page = { time: 1000, lock: "visible", hidden: false, frames: [], observers: [], layers: 0 };
  const app = loadScripts(["static/js/text-bands.js"], {
    body: `<nav id="appSidebar"></nav><dialog id="sheet"></dialog><div id="answer">${markup}</div>`,
    before(window) {
      window.performance.now = () => page.time;
      window.requestAnimationFrame = callback => page.frames.push(callback);
      Object.defineProperty(window.document, "hidden", { get: () => page.hidden });
      Object.defineProperty(window.document, "timeline", { value: { get currentTime() { return page.time - 300; } } });
      const styles = window.getComputedStyle;
      window.getComputedStyle = (element, ...rest) => element === window.document.documentElement
        ? { overflowY: page.lock } : styles.call(window, element, ...rest);
      window.IntersectionObserver = class {
        constructor(report, options) { this.report = report; this.options = options; this.targets = new Set(); page.observers.push(this); }
        observe(target) { this.targets.add(target); }
        unobserve(target) { this.targets.delete(target); }
      };
      const Watcher = window.MutationObserver;
      window.MutationObserver = class extends Watcher {
        observe(...args) { page.layers += 1; super.observe(...args); }
        disconnect() { page.layers = 0; super.disconnect(); }
      };
      window.Element.prototype.getAnimations = function () {
        const animationName = Object.entries(CHECKING).find(([selector]) => this.matches(selector))?.[1];
        if (!animationName) return [];
        this.band ||= { animationName, startTime: page.time - 300, held: null,
          get at() { return this.held ?? page.time - 300 - this.startTime; } };
        const resting = this.classList.contains(RESTING);
        if (resting && this.band.held === null) Object.assign(this.band, { held: this.band.at, startTime: null });
        // Unpaused, the browser goes on where the band was held.
        else if (!resting && this.band.held !== null) Object.assign(this.band, { startTime: page.time - 300 - this.band.held, held: null });
        return [this.band];
      };
    },
  });
  const { window, document } = app;
  const get = id => document.getElementById(id);
  const answer = get("answer");
  const frame = () => { const due = page.frames.splice(0); due.forEach(callback => callback(page.time)); };
  Object.assign(page, {
    ...app, get, answer, bands: window.App.textBands,
    // Where a band stands, in ms since its start.
    at: id => { const [band] = get(id).getAnimations(); return band.at; },
    pass(ms) { [...document.querySelectorAll(".cx-claim, .agent-correction")].forEach(span => span.getAnimations()); page.time += ms; },
    see(id, isIntersecting) { page.observers[0].report([{ target: get(id), isIntersecting }]); },
    // MutationObservers report in a microtask, then the frame runs.
    async cover(on) {
      page.lock = on ? "hidden" : "visible";
      get("sheet").toggleAttribute("open", on);
      await Promise.resolve();
      frame();
    },
    resting: () => ["a", "b", "c"].filter(id => get(id)?.classList.contains(RESTING)),
  });
  page.bands.watch(answer);
  frame();
  return page;
}

describe("the bands in the text", () => {
  it("rests a band outside the window and rejoins it to the others, through one observer", () => {
    const page = boot();
    expect(page.observers).toHaveLength(1);
    expect(page.resting()).toEqual([]);
    page.pass(500);
    page.see("b", false);
    expect(page.resting()).toEqual(["b"]);
    page.pass(700);
    expect([page.at("a"), page.at("b")]).toEqual([1200, 500]);
    page.see("b", true);
    expect(page.resting()).toEqual([]);
    expect([page.at("a"), page.at("b")]).toEqual([1200, 1200]);
    // Another render adds its sentences to the same observer.
    page.answer.insertAdjacentHTML("beforeend", '<span class="cx-claim is-agent-checking" id="d">D</span>');
    page.bands.watch(page.answer);
    expect(page.observers).toHaveLength(1);
    expect(page.observers[0].targets.size).toBe(4);
  });

  it("holds every band under a layer and goes on where the reader last saw them, in step", async () => {
    const page = boot();
    page.pass(400);
    page.see("b", false);
    page.pass(100);
    await page.cover(true);
    expect(page.resting()).toEqual(["a", "b", "c"]);
    page.pass(5000);
    // A sentence that comes back while the layer stands waits for it to go.
    page.see("b", true);
    expect(page.resting()).toEqual(["a", "b", "c"]);
    expect(page.bands.now()).toBe(1500);
    await page.cover(false);
    expect(page.resting()).toEqual([]);
    expect(["a", "b", "c"].map(page.at)).toEqual([500, 500, 500]);
    page.pass(300);
    expect(["a", "b", "c"].map(page.at)).toEqual([800, 800, 800]);
    expect(page.bands.now()).toBe(1800);
  });

  it("rests in a hidden page, which draws no frame", () => {
    const page = boot();
    page.pass(200);
    page.hidden = true;
    page.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(page.resting()).toEqual(["a", "b", "c"]);
    page.pass(60000);
    page.hidden = false;
    page.document.dispatchEvent(new page.window.Event("visibilitychange"));
    expect(page.resting()).toEqual([]);
    expect(page.at("a")).toBe(200);
  });

  it("watches the page only while a band stands in it", async () => {
    const page = boot();
    expect(page.layers).toBeGreaterThan(0);
    page.answer.textContent = "The answer, checked.";
    page.bands.watch(page.answer);
    expect(page.layers).toBe(0);
    expect(page.observers[0].targets.size).toBe(0);
    await page.cover(true);
    expect(page.frames).toHaveLength(0);
  });

  it("leaves the bands alone where the browser cannot observe", () => {
    const { window, document } = loadScripts(["static/js/text-bands.js"], {
      body: '<p id="answer"><span class="agent-correction">C</span></p>', before(w) { delete w.IntersectionObserver; } });
    const styles = vi.spyOn(window, "getComputedStyle");
    window.App.textBands.watch(document.getElementById("answer"));
    expect(document.querySelector(`.${RESTING}`)).toBeNull();
    expect(styles).not.toHaveBeenCalled();
  });
});
