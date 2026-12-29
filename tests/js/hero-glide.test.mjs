import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

describe("leaving the start screen", () => {
  function shell(classes) {
    const { window } = loadScripts(["static/js/app-core.js"], {
      body: '<div class="input-section"><div class="chat-input-container"></div></div><div class="response-section"></div>',
      before(window) {
        window.document.body.className = classes;
        window.matchMedia = () => ({ matches: false, addEventListener() {} });
      },
    });
    window.Element.prototype.animate = vi.fn();
    const box = window.document.querySelector(".chat-input-container");
    box.getBoundingClientRect = vi.fn(() => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }));
    return { window, box, body: window.document.body };
  }

  it("reads the field's place, which it glides from", () => {
    const { window, box, body } = shell("is-hero");
    window.exitHeroMode();
    expect(body.classList.contains("is-hero")).toBe(false);
    expect(box.getBoundingClientRect).toHaveBeenCalled();
  });

  it("hands the project field to UIKit without measuring the start screen in between", () => {
    const { window, box, body } = shell("is-hero is-project-field");
    window.document.documentElement.classList.add("native-tabs-ready");
    window.App.nativeChat = { available: () => true };
    window.App.anchorGlide();
    body.classList.replace("is-project-field", "is-project-sending");
    window.exitHeroMode();
    expect(body.classList.contains("is-hero")).toBe(false);
    expect(box.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it("uses only the last destination when two crossings precede the next paint", () => {
    const { window, box, body } = shell("is-hero");
    const pending = new Set();
    window.requestAnimationFrame = fn => { pending.add(fn); return fn; };
    window.cancelAnimationFrame = fn => pending.delete(fn);
    window.App.resizeQuestionInput = vi.fn();
    window.exitHeroMode();
    window.App.glideComposer(() => body.classList.add("is-hero"));
    for (const draw of pending) draw();
    expect(window.App.resizeQuestionInput).toHaveBeenCalledTimes(1);
    expect(box.getBoundingClientRect).toHaveBeenCalledTimes(2);
    expect(box.animate).not.toHaveBeenCalled();
    expect(body.className).toBe("is-hero");
  });

  // A read there forces the layout of the thread that is being drawn.
  it("reads nothing where a thread stands already", () => {
    const { window, box, body } = shell("direct-comparison-active");
    window.exitHeroMode();
    expect(body.className).toBe("");
    window.enterDirectComparisonView();
    expect(body.className).toBe("direct-comparison-active");
    expect(box.getBoundingClientRect).not.toHaveBeenCalled();
  });
});
