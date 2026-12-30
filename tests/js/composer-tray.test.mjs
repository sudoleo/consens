import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The field of the iPhone app stands under a tray whose rows have the heights given here.
function field({ native = true } = {}) {
  let settle, now = 1000;
  const animations = [], heights = { attachmentBar: 0, composerQuote: 0 };
  const { window } = loadScripts(["static/js/composer-tray.js"], {
    body: `<div class="input-section"><div class="chat-input-container" style="--native-editor-height: 50px">
      <div id="composerQuote" class="composer-quote"></div><div id="attachmentBar" class="attachment-bar"></div><textarea></textarea></div></div>`,
    before(page) {
      page.document.documentElement.classList.toggle("native-chat", native);
      page.App = { ...page.App, nativeChat: {}, motion: { ease: () => "linear", reduced: () => false } };
      page.ResizeObserver = class { constructor(run) { settle = run; } observe() {} };
      page.performance.now = () => now;
      const box = page.document.querySelector(".chat-input-container");
      const measure = (name, get) => Object.defineProperty(page.HTMLElement.prototype, name, { get, configurable: true });
      const sum = () => heights.attachmentBar + heights.composerQuote;
      measure("offsetHeight", function () { return this === box ? 50 + sum() : heights[this.id] ?? 0; });
      // The field keeps its place on the page: the tray grows upwards.
      measure("offsetTop", function () { return this === box ? 500 - sum() : this.id === "attachmentBar" ? heights.composerQuote : 0; });
      measure("offsetParent", function () { return this.parentElement; });
      page.Element.prototype.animate = function (frames, options) {
        const animation = { id: options.pseudoElement || this.id, frames, effect: { getComputedTiming: () => ({ progress: .5 }) }, cancel() { this.gone = true; } };
        animations.push(animation);
        return animation;
      };
    },
  });
  if (!settle) window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  return { window, animations, wait: ms => { now += ms; }, set(next) { Object.assign(heights, next); settle(); return animations.splice(0); } };
}
const starts = list => Object.fromEntries(list.map(({ id, frames }) => [id, frames[0]]));

describe("the tray over the app's message field", () => {
  it("lets a new row rise and the ones over it make way in one glide", () => {
    const tray = field();
    tray.set({});
    expect(starts(tray.set({ composerQuote: 60 }))).toEqual({ composerQuote: { translate: "0 10px", opacity: 0 } });
    const both = starts(tray.set({ attachmentBar: 48 }));
    expect(both.attachmentBar).toEqual({ translate: "0 10px", opacity: 0 });
    // Pushed up by the row that came in under it, on from half of its own way.
    expect(both.composerQuote.translate).toBe("0 53px");
    // What stands there already does not fade.
    expect(both.composerQuote.opacity).toBeUndefined();
  });

  it("closes up when a row goes", () => {
    const tray = field();
    tray.set({ composerQuote: 60, attachmentBar: 48 });
    expect(starts(tray.set({ attachmentBar: 0 })).composerQuote.translate).toBe("0 -48px");
  });

  it("stands still for another chat's tray and in a browser", () => {
    const tray = field();
    tray.set({});
    tray.window.dispatchEvent(new tray.window.CustomEvent("consensio:run-registry-change", { detail: { type: "saved-view" } }));
    expect(tray.set({ attachmentBar: 48 })).toEqual([]);
    tray.wait(200);
    expect(tray.set({ composerQuote: 60 })).not.toEqual([]);
    const page = field({ native: false });
    page.set({});
    expect(page.set({ attachmentBar: 48 })).toEqual([]);
  });
});
