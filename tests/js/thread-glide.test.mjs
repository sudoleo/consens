import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The layout under test: blocks stacked in a page whose window sees its end.
function page({ room = 700 } = {}) {
  const { window } = loadScripts(["static/js/thread-glide.js"], {
    body: `<div class="container"><p id="ask">Question</p><div id="answer"><div class="agent-progress"><p id="one">One</p><p id="status">Thinking</p></div></div></div>`,
  });
  const { document } = window;
  const heights = new Map(), animations = [];
  const preview = document.querySelector(".agent-progress"), root = document.querySelector(".container");
  Object.defineProperty(window, "innerHeight", { value: room, configurable: true });
  let scroll = 0;
  const leaves = () => [...document.querySelectorAll("p")];
  const heightOf = node => (node.matches("p") ? heights.get(node.id) ?? 40 : [...node.querySelectorAll("p")].reduce((sum, p) => sum + heightOf(p), 0));
  const total = () => leaves().reduce((sum, p) => sum + heightOf(p), 0);
  const topOf = node => {
    const first = node.matches("p") ? node : node.querySelector("p"), all = leaves();
    const own = all.slice(0, all.indexOf(first)).reduce((sum, p) => sum + heightOf(p), 0) - scroll;
    const under = animations.filter(a => a.node === node && a.playState === "running" && a.frames[0].transform);
    return own + (under.length ? Number(/-?[\d.]+/.exec(under.at(-1).frames[0].transform)[0]) : 0);
  };
  window.Element.prototype.getBoundingClientRect = function () {
    const top = topOf(this), height = heightOf(this);
    return { top, height, bottom: top + height, left: 0, right: 300, width: 300 };
  };
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { get() { return heightOf(this); }, configurable: true });
  window.Element.prototype.animate = function (frames, options) {
    const animation = { node: this, frames, options, playState: "running", currentTime: 0, cancel() { this.playState = "idle"; } };
    animations.push(animation);
    return animation;
  };
  const toEnd = () => { scroll = Math.max(0, total() - room); return true; };
  window.App.chatScroll = { toEndNow: vi.fn(toEnd) };
  Object.defineProperty(window, "scrollY", { get: () => scroll, configurable: true });
  const scrollBy = by => { scroll += by; };
  const add = (id, height = 40, before = "status") => {
    const line = document.createElement("p");
    line.id = id;
    heights.set(id, height);
    preview.insertBefore(line, document.getElementById(before));
    return line;
  };
  const of = id => animations.filter(a => a.node.id === id);
  const slide = id => of(id).filter(a => a.frames[0].transform);
  return { window, document, preview, root, heights, animations, add, of, slide, toEnd, scrollBy, glide: window.App.threadGlide };
}

describe("a line that joins the live answer", () => {
  it("lifts what stands over it and leaves the status where it is", () => {
    const p = page({ room: 120 });
    p.toEnd();
    expect(p.glide.run(p.preview, () => p.glide.enter(p.add("two", 60)))).toBe(true);
    expect(p.window.App.chatScroll.toEndNow).toHaveBeenCalledOnce();
    expect(p.slide("ask")[0].frames[0].transform).toBe("translateY(60.00px)");
    expect(p.slide("one")[0].frames[0].transform).toBe("translateY(60.00px)");
    expect(p.slide("one")[0].frames.at(-1).transform).toBe("translateY(0.00px)");
    expect(p.of("status")).toEqual([]);
    // The new line has its room first, then its words.
    const [fade] = p.of("two").filter(a => "opacity" in a.frames[0]);
    expect(fade.frames.map(frame => frame.opacity)).toEqual([0, 0, 1]);
  });

  it("goes on from where a line stands when the next one comes", () => {
    const p = page({ room: 120 });
    p.toEnd();
    p.glide.run(p.preview, () => p.add("two", 60));
    p.glide.run(p.preview, () => p.add("three", 30));
    expect(p.slide("one")).toHaveLength(2);
    expect(p.slide("one")[0].playState).toBe("idle");
    expect(p.slide("one")[1].frames[0].transform).not.toBe("translateY(0.00px)");
  });

  it("makes up for no scroll of someone who reads elsewhere", () => {
    const p = page({ room: 120 });
    p.window.App.chatScroll.toEndNow.mockImplementation(() => false);
    p.glide.run(p.preview, () => { p.add("two", 60); p.scrollBy(5); });
    expect(p.slide("ask")).toEqual([]);
    expect(p.slide("one")).toEqual([]);
    expect(p.slide("status")[0].frames[0].transform).toBe("translateY(-60.00px)");
  });

  it("moves nothing for words that change in place", () => {
    const p = page();
    expect(p.glide.run(p.preview, () => { p.document.getElementById("status").textContent = "Searching"; })).toBe(false);
    expect(p.animations).toEqual([]);
  });

  it("puts many missed steps in place at once, nothing flies across the window", () => {
    const p = page({ room: 200 });
    p.toEnd();
    p.glide.run(p.preview, () => { for (let i = 0; i < 12; i++) p.glide.enter(p.add(`m${i}`)); });
    expect(p.animations.filter(a => a.frames[0].transform)).toEqual([]);
    expect(p.of("m3")[0].frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });

  it("glides any distance for whoever asks for it: a picture that came late", () => {
    const p = page({ room: 200 });
    p.toEnd();
    p.glide.run(p.preview, () => { for (let i = 0; i < 12; i++) p.add(`m${i}`); }, { far: Infinity });
    expect(p.animations.filter(a => a.frames[0].transform).length).toBeGreaterThan(0);
  });

  it("says which lines left and where they were seen", () => {
    const p = page();
    const leave = vi.fn();
    p.add("two");
    p.glide.run(p.preview, () => p.document.getElementById("one").remove(), { leave });
    expect(leave.mock.calls[0][0]).toEqual([{ node: expect.objectContaining({ id: "one" }), top: 0 }]);
  });

  it("changes at once where nobody looks, and still changes", () => {
    const p = page();
    Object.defineProperty(p.document, "hidden", { value: true, configurable: true });
    expect(p.glide.run(p.preview, () => p.glide.enter(p.add("two")))).toBe(false);
    expect(p.document.getElementById("two")).not.toBe(null);
    expect(p.animations).toEqual([]);
  });
});
