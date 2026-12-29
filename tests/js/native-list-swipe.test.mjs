import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The look and the real finger are tests/e2e/test_ios_navigation.py.
const left = row => (row.style.translate ? parseFloat(row.style.translate) : 0);
function history({ app = true, list = false, settles = false, confirms = false } = {}) {
  const run = vi.fn();
  const opened = vi.fn();
  const { window, document } = loadScripts(["static/js/motion.js", "static/js/native-list-swipe.js",
    "static/js/native-swipe-icons.js", ...(list ? ["static/js/chat-list.js"] : [])], {
    body: `<aside id="appSidebar" class="active"><div id="bookmarksContainer">
      <div class="bookmark" data-id="a"><p>A</p><button class="bookmark-menu-button"></button></div>
      <div class="bookmark" data-id="b"><p>B</p></div>
      <div class="bookmark is-pending" data-id="c"><p>C</p></div></div></aside>`,
    before(window) {
      if (app) window.document.documentElement.classList.add("native-tabs", "native-tabs-ready");
      Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get() { return this.matches(".bookmark-swipe") ? this.childElementCount * 52 + 8 : 374; },
      });
      window.HTMLElement.prototype.getBoundingClientRect = function () {
        return { width: this.offsetWidth, left: 8, right: 8 + this.offsetWidth };
      };
      window.App = {
        t: text => text,
        haptic: vi.fn(),
        chatRow: { actions: id => ["pin", "delete", ...(settles ? ["settle"] : [])]
          .map(action => ({ action, label: action, path: "M0 0", full: action === "settle",
            leaves: action === "delete" && !confirms, run: () => run(action, id) })) },
      };
    },
  });
  window.App.motion.reduced = () => true;
  document.getElementById("bookmarksContainer").addEventListener("click", opened);
  const row = id => document.querySelector(`[data-id="${id}"]`);
  let now = 0;
  const point = (type, target, x, y = 20, elapsed = 200) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    now += elapsed;
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "touch" }, timeStamp: { value: now } });
    target.dispatchEvent(event);
  };
  const pull = (id, path, end = "pointerup", clicks = true) => {
    const at = row(id).querySelector("p");
    point("pointerdown", at, 300, 20);
    for (const [x, y = 20] of path) point("pointermove", at, x, y);
    point(end, at, ...path.at(-1));
    if (clicks) at.click();
  };
  const tray = () => document.querySelector(".bookmark-swipe");
  return { window, document, row, pull, tray, run, opened, point };
}

describe("a chat's row in the iPhone app", () => {
  it("never regroups the list to follow a finger, even when the row returns", async () => {
    const { window, document, row, point } = history({ list: true });
    if (document.readyState === "loading") {
      await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    const ordered = vi.fn(() => []);
    window.App.chatProjects = { ordered };
    const at = row("a").querySelector("p");
    point("pointerdown", at, 300);
    for (let x = 280; x >= 162; x -= 2) {
      point("pointermove", at, x);
      await Promise.resolve();
    }
    point("pointerup", at, 162);
    await Promise.resolve();
    window.App.nativeListSwipe.close({ now: true });
    await Promise.resolve();
    expect(ordered).not.toHaveBeenCalled();
    row("a").style.display = "none";
    await Promise.resolve();
    expect(ordered).toHaveBeenCalledOnce();
  });

  it("paints once per frame and releases from the latest sample even between frames", () => {
    const { window, row, point } = history();
    const at = row("a");
    const frames = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => frames.delete(id);
    point("pointerdown", at, 300);
    for (let x = 280; x >= 256; x--) point("pointermove", at, x);
    expect(frames.size).toBe(1);
    expect(left(at)).toBe(0);
    const [paint] = frames.values();
    frames.clear();
    paint();
    expect(left(at)).toBe(-34);
    point("pointermove", at, 190);
    point("pointerup", at, 190);
    expect(frames.size).toBe(0);
    expect(left(at)).toBe(-112);
  });

  it("starts at rest after a hold and waits for the row to finish moving", () => {
    vi.useFakeTimers();
    try {
      const { window, row, point, tray } = history();
      window.setTimeout = setTimeout;
      window.clearTimeout = clearTimeout;
      window.App.motion.reduced = () => false;
      const at = row("a");
      point("pointerdown", at, 300);
      point("pointermove", at, 240);
      point("pointerup", at, 240);
      const { duration, easing } = window.App.motion.carry(50, 112, 0, "state");
      expect(at.style.transitionTimingFunction).toBe(easing);
      vi.advanceTimersByTime(duration);
      expect(tray()).not.toBeNull();
      const ended = new window.Event("transitionend", { bubbles: true });
      Object.defineProperty(ended, "propertyName", { value: "translate" });
      at.dispatchEvent(ended);
      expect(tray()).toBeNull();
      expect(at.style.transitionTimingFunction).toBe("");
    } finally { vi.useRealTimers(); }
  });

  it("carries a flick from the last painted frame even when its final sample is pending", () => {
    const { window, row, point } = history();
    window.App.motion.reduced = () => false;
    const at = row("a");
    point("pointerdown", at, 300);
    point("pointermove", at, 255, 20, 45);
    expect(left(at)).toBe(-35);
    window.requestAnimationFrame = () => 1;
    point("pointermove", at, 230, 20, 25);
    point("pointerup", at, 230, 20, 1);
    const { duration, easing } = window.App.motion.carry(77, 112, 1, "state");
    expect(at.style.transitionTimingFunction).toBe(easing);
    expect(at.style.transitionDuration).toBe(`${duration}ms`);
    expect(left(at)).toBe(-112);
  });

  it("catches a settling row where the finger sees it, even on a second reversal", () => {
    const { window, row, point, pull } = history();
    window.App.motion.reduced = () => false;
    const at = row("a");
    pull("a", [[190]]);
    const style = vi.spyOn(window, "getComputedStyle").mockReturnValue({ translate: "-48px" });
    point("pointerdown", at, 120);
    point("pointermove", at, 145);
    expect(left(at)).toBe(-33);
    point("pointerup", at, 145);
    style.mockReturnValue({ translate: "-15px" });
    point("pointerdown", at, 240);
    point("pointermove", at, 200);
    expect(left(at)).toBe(-45);
    expect(at.querySelectorAll(".bookmark-swipe")).toHaveLength(1);
    point("pointercancel", at, 200);
  });

  it("shows Pin and Delete when it is pulled to the left, and opens no chat", () => {
    const { row, pull, tray, run, opened } = history();
    pull("a", [[280], [200], [180]]);
    expect(tray().parentElement).toBe(row("a"));
    expect(left(row("a"))).toBe(-112);
    expect([...tray().querySelectorAll("button")].map(b => b.getAttribute("aria-label"))).toEqual(["pin", "delete"]);
    expect(opened).not.toHaveBeenCalled();
    tray().querySelector('[data-action="delete"]').click();
    expect(run.mock.calls).toEqual([["delete", "a"]]);
    expect(tray()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });

  it("settles a chat pulled far to the left, and says when it is far enough", () => {
    const { window, row, pull, tray, run, opened, point } = history({ settles: true });
    const at = row("a").querySelector("p");
    point("pointerdown", at, 300);
    point("pointermove", at, 160);
    expect(tray().hasAttribute("data-armed")).toBe(false);
    point("pointermove", at, 70);
    expect(tray().hasAttribute("data-armed")).toBe(true);
    expect(window.App.haptic).toHaveBeenCalledOnce();
    // Back again: nothing is settled, the buttons stay.
    point("pointermove", at, 170);
    expect(tray().hasAttribute("data-armed")).toBe(false);
    point("pointerup", at, 170);
    expect(run).not.toHaveBeenCalled();
    expect(left(row("a"))).toBe(-164);
    window.App.nativeListSwipe.close({ now: true });

    pull("b", [[200], [70]]);
    expect(run.mock.calls).toEqual([["settle", "b"]]);
    expect(opened).not.toHaveBeenCalled();
    // It could not be settled after all: the row stands where it was.
    expect(tray()).toBeNull();
    expect(row("b").dataset.swipe).toBeUndefined();
    expect(left(row("b"))).toBe(0);
  });

  it("does not force a layout of the new tray on the first drag frame", () => {
    const { window, row, point } = history({ settles: true });
    const forced = [];
    const width = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetWidth").get;
    Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", {
      get() {
        if (row("a").querySelector(".bookmark-swipe")) forced.push(this.className);
        return width.call(this);
      },
    });
    point("pointerdown", row("a"), 300);
    point("pointermove", row("a"), 276);
    expect(left(row("a"))).toBe(-14);
    expect(forced).toEqual([]);
    const buttons = row("a").querySelector(".bookmark-swipe");
    const write = vi.spyOn(buttons.style, "setProperty");
    for (let x = 274; x >= 126; x -= 2) point("pointermove", row("a"), x);
    expect(write).not.toHaveBeenCalled();
    point("pointermove", row("a"), 110);
    expect(write).toHaveBeenCalledOnce();
    point("pointercancel", row("a"), 276);
  });

  it("does not repeatedly tick at the boundary, and still respects the release side", () => {
    const { window, row, point, run, tray } = history({ settles: true });
    const at = row("a");
    point("pointerdown", at, 300);
    // At 55% of 374 plus the 10 px intent threshold, x = 84.3.
    for (const x of [100, 84, 85, 84, 85, 84, 85]) point("pointermove", at, x);
    expect(window.App.haptic).toHaveBeenCalledOnce();
    expect(tray().hasAttribute("data-armed")).toBe(false);
    point("pointerup", at, 85);
    expect(run).not.toHaveBeenCalled();
    expect(window.App.haptic).toHaveBeenCalledOnce();
    expect(left(at)).toBe(-164);
  });

  it("can start before the icons arrive and never replaces them under a finger", () => {
    const { window, row, point, tray, run } = history({ settles: true });
    const icons = window.App.nativeSwipeIcons;
    window.App.nativeSwipeIcons = { get: () => null };
    point("pointerdown", row("a"), 300);
    point("pointermove", row("a"), 120);
    expect(tray().querySelectorAll(".swipe-menu-icon")).toHaveLength(3);
    window.App.nativeSwipeIcons = icons;
    point("pointermove", row("a"), 55);
    expect(tray().querySelectorAll(".swipe-menu-icon")).toHaveLength(3);
    point("pointerup", row("a"), 55);
    expect(run.mock.calls).toEqual([["settle", "a"]]);
    point("pointerdown", row("b"), 300);
    point("pointermove", row("b"), 110);
    expect(tray().querySelectorAll(".swipe-symbol")).toHaveLength(2);
    expect(tray().querySelector(".swipe-dial .swipe-charge")).not.toBeNull();
    point("pointercancel", row("b"), 110);
  });

  it.each(["pull", "settle", "delete"])("carries the tray out from its visible position on %s", action => {
    const { window, row, run, tray, pull } = history({ settles: true });
    window.App.motion.reduced = () => false;
    const at = row("a");
    const tap = action !== "pull";
    pull("a", [[190], [tap ? 120 : 70]]);
    if (tap) {
      const button = tray().querySelector(`[data-action="${action}"]`);
      button.click();
      button.click();
    }
    expect(run).not.toHaveBeenCalled();
    expect(at.dataset.swipe).toBe("out");
    // The last visible button must clear x = 0. A full pull leaves one, a tap three.
    expect(left(at)).toBe(-(382 + (tap ? 156 : 52)));
    const ended = new window.Event("transitionend", { bubbles: true });
    Object.defineProperty(ended, "propertyName", { value: "translate" });
    at.dispatchEvent(ended);
    expect(run.mock.calls).toEqual([[tap ? action : "settle", "a"]]);
    expect(tray()).toBeNull();
  });

  it("measures Pin before the tray comes back and keeps a row awaiting confirmation", () => {
    const { window, row, run, tray, pull } = history({ confirms: true });
    const glide = vi.fn(change => {
      expect(left(row("a"))).toBe(-112);
      change();
    });
    window.App.sidebarGlide = { run: glide };
    pull("a", [[175]]);
    tray().querySelector('[data-action="pin"]').click();
    expect(glide).toHaveBeenCalledWith(expect.any(Function), { lifted: [row("a")], rows: true });
    expect(run.mock.calls).toEqual([["pin", "a"]]);
    window.App.motion.reduced = () => false;
    pull("b", [[175]]);
    tray().querySelector('[data-action="delete"]').click();
    expect(row("b").dataset.swipe).toBe("rest");
    expect(left(row("b"))).toBe(0);
    expect(run.mock.calls.at(-1)).toEqual(["delete", "b"]);
  });

  it("settles nothing when the touch is taken away, or the chat cannot be settled", () => {
    const { pull, tray, run } = history({ settles: true });
    pull("a", [[200], [80]], "pointercancel");
    expect(tray()).toBeNull();
    expect(run).not.toHaveBeenCalled();
    const works = history();
    works.pull("a", [[200], [80]]);
    expect(works.tray()).not.toBeNull();
    expect(left(works.row("a"))).toBe(-112);
    expect(works.run).not.toHaveBeenCalled();
  });

  it("slides the row out before it settles, whatever comes on screen meanwhile", () => {
    vi.useFakeTimers();
    try {
      const { window, row, pull, run, point, tray } = history({ settles: true });
      window.setTimeout = setTimeout;
      window.App.motion.reduced = () => false;
      pull("a", [[200], [80]]);
      expect(run).not.toHaveBeenCalled();
      expect(row("a").dataset.swipe).toBe("out");
      // The row on its way out is no longer to be had.
      point("pointerdown", row("a"), 300);
      point("pointermove", row("a"), 200);
      expect(row("a").dataset.swipe).toBe("out");
      window.App.nativeListSwipe.close({ now: true });
      vi.runAllTimers();
      expect(run.mock.calls).toEqual([["settle", "a"]]);
      expect(tray()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("keeps the list from scrolling only while a row follows the finger", async () => {
    const { window, document, row, point } = history();
    if (document.readyState === "loading") {
      await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    const at = row("a").querySelector("p");
    const held = () => {
      const event = new window.Event("touchmove", { bubbles: true, cancelable: true });
      at.dispatchEvent(event);
      return event.defaultPrevented;
    };
    point("pointerdown", at, 300);
    expect(held()).toBe(false);
    point("pointermove", at, 260, 40);
    expect(held()).toBe(true);
    point("pointerup", at, 260, 40);
    expect(held()).toBe(false);
    point("pointerdown", at, 300);
    point("pointermove", at, 296, 60);
    expect(held()).toBe(false);
  });

  it("leaves scrolling, a pull to the right and a chat being written alone", () => {
    const { pull, tray } = history();
    pull("a", [[296, 60], [150, 90]], "pointercancel");
    expect(tray()).toBeNull();
    pull("a", [[320], [390]]);
    expect(tray()).toBeNull();
    pull("c", [[280], [180]]);
    expect(tray()).toBeNull();
  });

  it("goes back after a short pull, and after a tap that opens nothing", () => {
    const { pull, tray, opened, row, point } = history();
    pull("a", [[285], [270], [270]]);
    expect(tray()).toBeNull();
    pull("a", [[280], [180], [180]]);
    expect(tray()).not.toBeNull();
    const other = row("b").querySelector("p");
    point("pointerdown", other, 100);
    point("pointerup", other, 100);
    other.click();
    expect(tray()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    other.click();
    expect(opened).toHaveBeenCalledOnce();
  });

  it("takes a quick tap on Delete right after the pull", () => {
    const { pull, tray, run, point } = history();
    pull("a", [[280], [180]], "pointerup", false);
    const button = tray().querySelector('[data-action="delete"]');
    point("pointerdown", button, 370);
    point("pointerup", button, 370);
    button.click();
    expect(run).toHaveBeenCalledOnce();
  });

  it("goes back when History makes way for another view", async () => {
    const { document, pull, tray } = history();
    if (document.readyState === "loading") {
      await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    pull("a", [[280], [180], [180]]);
    expect(tray()).not.toBeNull();
    document.getElementById("appSidebar").classList.remove("active");
    await Promise.resolve();
    expect(tray()).toBeNull();
  });

  it("keeps a finger on a heading of the list from sending the page away", () => {
    const { window, document, point, tray } = history();
    document.getElementById("bookmarksContainer").insertAdjacentHTML("afterbegin", '<div class="chat-list-heading"><h3>Today</h3></div>');
    const at = document.querySelector(".chat-list-heading > h3");
    expect(window.App.nativeListSwipe.takes(at)).toBe(true);
    point("pointerdown", at, 300);
    point("pointermove", at, 180);
    point("pointerup", at, 180);
    expect(tray()).toBeNull();
    expect(window.App.nativeListSwipe.takes(document.getElementById("appSidebar"))).toBe(false);
  });

  it("does nothing in a browser, where the finger moves the drawer", () => {
    const { window, pull, row, tray } = history({ app: false });
    expect(window.App.nativeListSwipe.takes(row("a"))).toBe(false);
    pull("a", [[280], [180]]);
    expect(tray()).toBeNull();
  });
});
