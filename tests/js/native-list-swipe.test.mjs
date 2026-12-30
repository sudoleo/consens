import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The look and the real finger are tests/e2e/test_ios_navigation.py. iOS moves
// the row: here its scroll events are written by hand.
const WIDTH = 374;
async function history({ app = true, list = false, settles = false, confirms = false } = {}) {
  const run = vi.fn();
  const opened = vi.fn();
  const slides = [];
  const { window, document } = loadScripts(["static/js/motion.js", "static/js/native-list-swipe.js",
    "static/js/native-swipe-icons.js", ...(list ? ["static/js/chat-list.js"] : [])], {
    body: `<aside id="appSidebar" class="active"><div class="sidebar-content"><div id="bookmarksContainer">
      <div class="bookmark" data-id="a"><p>A</p><button class="bookmark-menu-button"></button></div>
      <div class="bookmark" data-id="b"><p>B</p></div>
      <div class="bookmark is-pending" data-id="c"><p>C</p></div></div></div></aside>`,
    before(window) {
      if (app) window.document.documentElement.classList.add("native-tabs", "native-tabs-ready");
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      const proto = window.HTMLElement.prototype;
      Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => WIDTH });
      Object.defineProperty(proto, "scrollWidth", { configurable: true, get() { return this.dataset.swipe ? WIDTH * 2 + 172 : WIDTH; } });
      proto.scrollTo = function (to) { slides.push({ row: this, ...to }); };
      window.App = {
        t: text => text,
        haptic: vi.fn(),
        chatRow: { actions: id => (id === "c" ? [] : ["pin", "delete", ...(settles ? ["settle"] : [])])
          .map(action => ({ action, label: action, path: "M0 0", full: action === "settle",
            leaves: action === "delete" && !confirms, run: () => run(action, id) })) },
      };
    },
  });
  if (document.readyState === "loading") {
    await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  window.App.motion.reduced = () => false;
  document.getElementById("bookmarksContainer").addEventListener("click", opened);
  const row = id => document.querySelector(`[data-id="${id}"]`);
  const scroll = (id, ...path) => {
    for (const left of path) {
      row(id).scrollLeft = left;
      row(id).dispatchEvent(new window.Event("scroll"));
    }
  };
  const touch = (type, target = document.body) => {
    const event = new window.Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", { value: type === "touchstart" ? [{}] : [] });
    target.dispatchEvent(event);
  };
  const press = target => {
    const event = new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "isPrimary", { value: true });
    target.dispatchEvent(event);
  };
  const tap = target => { press(target); target.click(); };
  const pull = (id, ...path) => { touch("touchstart", row(id)); scroll(id, ...path); };
  const trays = () => [...document.querySelectorAll(".bookmark-swipe")];
  const button = action => document.querySelector(`.bookmark-swipe [data-action="${action}"]`);
  return { window, document, row, scroll, touch, press, tap, pull, trays, button, run, opened, slides };
}

afterEach(() => vi.useRealTimers());

describe("a chat's row in the iPhone app", () => {
  it("never regroups the list while a row moves", async () => {
    const { window, row, pull, touch, scroll } = await history({ list: true });
    const ordered = vi.fn(() => []);
    window.App.chatProjects = { ordered };
    pull("a", 20, 60, 120);
    await Promise.resolve();
    touch("touchend");
    scroll("a", 60, 0);
    await Promise.resolve();
    expect(ordered).not.toHaveBeenCalled();
    row("a").style.display = "none";
    await Promise.resolve();
    expect(ordered).toHaveBeenCalledOnce();
  });

  it("puts the buttons there once, with the first movement, and never moves the row itself", async () => {
    const { row, pull, trays, button, slides } = await history({ settles: true });
    pull("a", 2);
    const [tray] = trays();
    expect(tray.parentElement).toBe(row("a"));
    expect([...tray.querySelectorAll("button")].map(b => b.getAttribute("aria-label"))).toEqual(["pin", "delete", "settle"]);
    const settle = button("settle");
    pull("a", 40, 90, 172);
    expect(trays()).toEqual([tray]);
    expect(button("settle")).toBe(settle);
    expect(row("a").style.translate).toBe("");
    expect(slides).toEqual([]);
  });

  it("reserves the room of the buttons it really has", async () => {
    const { row, pull } = await history();
    pull("a", 2);
    expect(row("a").style.getPropertyValue("--swipe-width")).toBe("120px");
    const works = await history({ settles: true });
    works.pull("a", 2);
    expect(works.row("a").style.getPropertyValue("--swipe-width")).toBe("172px");
  });

  it("takes the buttons away once the row is back and the finger has gone", async () => {
    const { row, pull, touch, trays } = await history();
    pull("a", 30, 0);
    expect(trays()).toHaveLength(1);
    touch("touchend");
    expect(trays()).toEqual([]);
    expect(row("a").dataset.swipe).toBeUndefined();
  });

  it("settles a chat pulled far and let go, once the row has left", async () => {
    const { window, row, pull, scroll, touch, trays, run, opened } = await history({ settles: true });
    pull("a", 100, 200);
    expect(row("a").hasAttribute("data-armed")).toBe(false);
    scroll("a", 230);
    expect(row("a").hasAttribute("data-armed")).toBe(true);
    expect(window.App.haptic).toHaveBeenCalledOnce();
    touch("touchend");
    scroll("a", 300, 400);
    expect(run).not.toHaveBeenCalled();
    scroll("a", 440);
    expect(run.mock.calls).toEqual([["settle", "a"]]);
    scroll("a", 0);
    expect(run).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
    // It could not be settled after all: the row stands where it was.
    expect(trays()).toEqual([]);
    expect(row("a").dataset.swipe).toBeUndefined();
    expect(row("a").scrollLeft).toBe(0);
    expect(row("a").style.visibility).toBe("");
  });

  it("settles nothing when the finger comes back before it lets go", async () => {
    const { row, pull, scroll, touch, run, trays } = await history({ settles: true });
    pull("a", 200, 240);
    expect(row("a").hasAttribute("data-armed")).toBe(true);
    scroll("a", 232);
    expect(row("a").hasAttribute("data-armed")).toBe(false);
    touch("touchend");
    scroll("a", 172);
    expect(run).not.toHaveBeenCalled();
    expect(trays()).toHaveLength(1);
  });

  it("ticks once at the boundary, however the thumb trembles", async () => {
    const { window, pull, scroll } = await history({ settles: true });
    pull("a", 200);
    // 55% of 390 is 214.5.
    scroll("a", 215, 213, 216, 212, 215, 210);
    expect(window.App.haptic).toHaveBeenCalledOnce();
    scroll("a", 200);
    expect(window.App.haptic).toHaveBeenCalledTimes(2);
  });

  it("does not arm from momentum, nor a chat that cannot be settled now", async () => {
    const flick = await history({ settles: true });
    flick.pull("a", 120);
    flick.touch("touchend");
    flick.scroll("a", 180, 260);
    expect(flick.row("a").hasAttribute("data-armed")).toBe(false);
    const works = await history();
    works.pull("a", 200, 300);
    works.touch("touchend");
    expect(works.row("a").hasAttribute("data-armed")).toBe(false);
    expect(works.window.App.haptic).not.toHaveBeenCalled();
    expect(works.run).not.toHaveBeenCalled();
  });

  it("can start before the icons arrive and never replaces them under a finger", async () => {
    const { window, pull, trays, scroll, touch } = await history({ settles: true });
    const icons = window.App.nativeSwipeIcons;
    window.App.nativeSwipeIcons = { get: () => null };
    pull("a", 20);
    expect(trays()[0].querySelectorAll(".swipe-menu-icon")).toHaveLength(3);
    window.App.nativeSwipeIcons = icons;
    scroll("a", 120);
    expect(trays()[0].querySelectorAll(".swipe-menu-icon")).toHaveLength(3);
    touch("touchend");
    pull("b", 20);
    expect(trays()).toHaveLength(1);
    expect(trays()[0].querySelectorAll(".swipe-menu-icon")).toHaveLength(0);
    expect(trays()[0].querySelector(".swipe-dial .swipe-charge")).not.toBeNull();
  });

  it.each(["settle", "delete"])("lets the row leave before a tapped %s runs, and runs it once", async action => {
    const { row, pull, touch, scroll, tap, button, run, slides, opened } = await history({ settles: true });
    pull("a", 172);
    touch("touchend");
    const at = button(action);
    tap(at);
    at.click();
    expect(row("a").dataset.swipe).toBe("tapped");
    expect(slides).toEqual([{ row: row("a"), left: WIDTH + 172, behavior: "smooth" }]);
    scroll("a", 300, 500);
    expect(run).not.toHaveBeenCalled();
    scroll("a", WIDTH + 172);
    expect(run.mock.calls).toEqual([[action, "a"]]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("still runs the action when a hidden list scrolls no more", async () => {
    vi.useFakeTimers();
    const { window, pull, touch, tap, button, run, trays } = await history({ settles: true });
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    pull("a", 172);
    touch("touchend");
    tap(button("settle"));
    // On its way out the row is no longer to be had.
    window.App.nativeListSwipe.close({ now: true });
    expect(run).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(run.mock.calls).toEqual([["settle", "a"]]);
    expect(trays()).toEqual([]);
  });

  it("measures Pin before the row goes back and keeps a row awaiting confirmation", async () => {
    const { window, row, pull, touch, tap, button, run, slides } = await history({ confirms: true });
    const glide = vi.fn(change => {
      expect(slides).toEqual([]);
      change();
    });
    window.App.sidebarGlide = { run: glide };
    pull("a", 120);
    touch("touchend");
    tap(button("pin"));
    expect(glide).toHaveBeenCalledWith(expect.any(Function), { lifted: [row("a")], rows: true });
    expect(run.mock.calls).toEqual([["pin", "a"]]);
    expect(slides).toEqual([{ row: row("a"), left: 0, behavior: "smooth" }]);
    pull("b", 120);
    touch("touchend");
    tap(button("delete"));
    expect(run.mock.calls.at(-1)).toEqual(["delete", "b"]);
    expect(row("b").dataset.swipe).toBe("open");
    expect(slides.at(-1)).toMatchObject({ row: row("b"), left: 0 });
  });

  it("settles nothing when the touch is taken away", async () => {
    const { row, pull, touch, scroll, run, slides } = await history({ settles: true });
    pull("a", 200, 260);
    touch("touchcancel");
    expect(row("a").hasAttribute("data-armed")).toBe(false);
    expect(slides).toEqual([{ row: row("a"), left: 0, behavior: "smooth" }]);
    scroll("a", 100, 0);
    expect(run).not.toHaveBeenCalled();
    expect(row("a").dataset.swipe).toBeUndefined();
  });

  it("offers nothing on a chat being written", async () => {
    const { pull, trays } = await history();
    pull("c", 20, 60);
    expect(trays()).toEqual([]);
  });

  it("goes back on a tap elsewhere, which opens nothing, and the next tap opens again", async () => {
    const { row, pull, touch, tap, scroll, opened, slides } = await history();
    pull("a", 120);
    touch("touchend");
    const other = row("b").querySelector("p");
    tap(other);
    expect(slides.at(-1)).toMatchObject({ row: row("a"), left: 0 });
    expect(opened).not.toHaveBeenCalled();
    scroll("a", 0);
    tap(other);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("goes back when the list scrolls away under it", async () => {
    const { window, document, row, pull, touch, slides } = await history();
    pull("a", 120);
    touch("touchend");
    document.querySelector(".sidebar-content").dispatchEvent(new window.Event("scroll"));
    expect(slides).toEqual([{ row: row("a"), left: 0, behavior: "smooth" }]);
  });

  it("takes the buttons away even when the way back is lost", async () => {
    vi.useFakeTimers();
    const { window, row, pull, touch, trays } = await history();
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    pull("a", 120);
    touch("touchend");
    window.App.nativeListSwipe.close();
    expect(trays()).toHaveLength(1);
    vi.runAllTimers();
    expect(trays()).toEqual([]);
    expect(row("a").scrollLeft).toBe(0);
  });

  it("stays open when the finger catches it on its way back", async () => {
    vi.useFakeTimers();
    const { window, pull, touch, trays } = await history();
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    pull("a", 120);
    touch("touchend");
    window.App.nativeListSwipe.close();
    pull("a", 60, 120);
    touch("touchend");
    vi.runAllTimers();
    expect(trays()).toHaveLength(1);
  });

  it("goes back without a slide with reduced motion", async () => {
    const { window, row, pull, touch, slides } = await history();
    window.App.motion.reduced = () => true;
    pull("a", 120);
    touch("touchend");
    window.App.nativeListSwipe.close();
    expect(slides).toEqual([{ row: row("a"), left: 0, behavior: "instant" }]);
  });

  it("goes back when History makes way for another view", async () => {
    const { document, row, pull, touch, trays } = await history();
    pull("a", 120);
    touch("touchend");
    document.getElementById("appSidebar").classList.remove("active");
    await Promise.resolve();
    expect(trays()).toEqual([]);
    expect(row("a").scrollLeft).toBe(0);
  });

  it("keeps a finger on a heading of the list from sending the page away", async () => {
    const { window, document } = await history();
    document.getElementById("bookmarksContainer").insertAdjacentHTML("afterbegin", '<div class="chat-list-heading"><h3>Today</h3></div>');
    expect(window.App.nativeListSwipe.takes(document.querySelector(".chat-list-heading > h3"))).toBe(true);
    expect(window.App.nativeListSwipe.takes(document.getElementById("appSidebar"))).toBe(false);
  });

  it("does nothing in a browser, where the finger moves the drawer", async () => {
    const { window, row } = await history({ app: false });
    expect(window.App.nativeListSwipe.takes(row("a"))).toBe(false);
  });
});
