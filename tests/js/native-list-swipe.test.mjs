import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The look and the real finger are tests/e2e/test_ios_navigation.py.
function history({ app = true } = {}) {
  const run = vi.fn();
  const opened = vi.fn();
  const { window, document } = loadScripts(["static/js/native-list-swipe.js"], {
    body: `<aside id="appSidebar" class="active"><div id="bookmarksContainer">
      <div class="bookmark" data-id="a"><p>A</p><button class="bookmark-menu-button"></button></div>
      <div class="bookmark" data-id="b"><p>B</p></div>
      <div class="bookmark is-pending" data-id="c"><p>C</p></div></div></aside>`,
    before(window) {
      if (app) window.document.documentElement.classList.add("native-tabs-ready");
      Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", { get: () => 112 });
      window.App = {
        t: text => text,
        motion: { reduced: () => true },
        chatRow: { actions: id => ["pin", "delete"].map(action => ({ action, label: action, path: "M0 0", run: () => run(action, id) })) },
      };
    },
  });
  document.getElementById("bookmarksContainer").addEventListener("click", opened);
  const row = id => document.querySelector(`[data-id="${id}"]`);
  let now = 0;
  const point = (type, target, x, y = 20) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    now += 200;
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
  it("shows Pin and Delete when it is pulled to the left, and opens no chat", () => {
    const { row, pull, tray, run, opened } = history();
    pull("a", [[280], [200], [180]]);
    expect(tray().parentElement).toBe(row("a"));
    expect(row("a").style.getPropertyValue("--row-swipe")).toBe("-112px");
    expect([...tray().querySelectorAll("button")].map(b => b.getAttribute("aria-label"))).toEqual(["pin", "delete"]);
    expect(opened).not.toHaveBeenCalled();
    tray().querySelector('[data-action="delete"]').click();
    expect(run.mock.calls).toEqual([["delete", "a"]]);
    expect(tray()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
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

  it("keeps a finger on a project's row from sending the page away", () => {
    const { window, document, point, tray } = history();
    document.getElementById("bookmarksContainer").insertAdjacentHTML("afterbegin", '<div class="chat-project"><button>P</button></div>');
    const at = document.querySelector(".chat-project > button");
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
