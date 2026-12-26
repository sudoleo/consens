/**
 * app-init.js -- Escape in the open sidebar drawer (up to 1099 px).
 *
 * The drawer closes on a plain Escape (capture handler on window), but what
 * lives in it takes its own Escape first: the chat search clears and closes
 * itself, and only the next Escape closes the drawer (the search's Escape
 * closed the whole drawer).
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

const bundles = JSON.parse(readFileSync(path.join(ROOT, "static/js/bundles.json"), "utf8"));
const APP_SCRIPTS = bundles.groups
  .filter((group) => group.kind === "classic" && ["head", "auth", "app"].includes(group.name))
  .flatMap((group) => group.files.map((entry) => (typeof entry === "string" ? entry : entry.file)))
  .filter((file) => !file.endsWith("auth-bootstrap.js"));

const APP_MARKUP = `
  <button id="toggleSidebarButton" class="sidebar-toggle" type="button"></button>
  <aside id="appSidebar" class="sidebar">
    <div class="sidebar-head">
      <button id="bookmarkSearchTrigger" type="button" aria-expanded="false"></button>
      <button id="sidebarToggleInner" class="sidebar-toggle" type="button"></button>
      <div class="sidebar-search-box"><input id="chatSearch" type="search"></div>
    </div>
    <div class="bookmarks-section">
      <div id="bookmarksContainer"></div>
    </div>
  </aside>
  <div class="container"></div>
  <button id="reasoningToggle" type="button"></button>
  <button id="feedbackButton" type="button"></button>
  <div id="feedbackModal"><button id="closeFeedbackModal" type="button"></button></div>
  <textarea id="questionInput"></textarea>
  <button id="sendButton" type="button"></button>
  <input id="openrouterKey">
`;

async function bootNarrowApp() {
  const errors = [];
  const loaded = loadScripts(APP_SCRIPTS, {
    body: APP_MARKUP,
    before(window) {
      window.addEventListener("error", (event) => errors.push(event.error || event.message));
      window.matchMedia = (query) => ({
        media: query,
        matches: query.includes("max-width"),
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
      });
      window.PointerEvent ??= window.MouseEvent;
      window.fetch = () => new Promise(() => {});
      window.HTMLCanvasElement.prototype.getContext = () => null;
      window.createStartDemoChip = () => {};
    },
  });
  if (loaded.document.readyState === "loading") {
    await new Promise((resolve) => loaded.document.addEventListener("DOMContentLoaded", resolve));
  }
  return { ...loaded, errors };
}

function escape(window, target) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

describe("Escape in the sidebar drawer", () => {
  it("closes the chat search first and the drawer only on the next Escape", async () => {
    const { window, document, errors } = await bootNarrowApp();
    const sidebar = document.querySelector(".sidebar");
    window.filterBookmarks = () => {};
    document.getElementById("toggleSidebarButton").click();
    expect(sidebar.classList.contains("active")).toBe(true);

    document.getElementById("bookmarkSearchTrigger").click();
    const search = document.getElementById("chatSearch");
    search.focus();
    search.value = "budget";
    expect(document.querySelector(".sidebar-head").classList.contains("is-searching")).toBe(true);

    escape(window, search);
    expect(sidebar.classList.contains("active")).toBe(true);
    expect(search.value).toBe("");
    expect(document.querySelector(".sidebar-head").classList.contains("is-searching")).toBe(false);
    // Back on the glyph that opened it.
    expect(document.activeElement.id).toBe("bookmarkSearchTrigger");

    escape(window, document.activeElement);
    expect(sidebar.classList.contains("active")).toBe(false);
    expect(errors).toEqual([]);
    window.close();
  });
});

async function touchDrawer(right = 0) {
  const { window, document, errors } = await bootNarrowApp();
  const sidebar = document.getElementById("appSidebar");
  const frames = new Map();
  let next = 0;
  window.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
  window.cancelAnimationFrame = id => frames.delete(id);
  const paint = () => {
    const current = [...frames.values()];
    frames.clear();
    current.forEach(fn => fn(16));
  };
  const measure = vi.spyOn(sidebar, "getBoundingClientRect").mockReturnValue({ width: 300, right });
  function touch(type, x, timeStamp, y = 400) {
    const event = new window.Event("pointer" + type, { bubbles: true });
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    Object.assign(event, { clientX: x, clientY: y, pointerId: 2, isPrimary: true, pointerType: "touch" });
    document.body.dispatchEvent(event);
  }
  return { sidebar, document, errors, touch, frames, paint, measure };
}

describe("the drawer follows the finger", () => {
  it("writes the latest sample once per frame and releases from that point", async () => {
    const { sidebar, document, errors, touch, frames, paint, measure } = await touchDrawer();
    touch("down", 4, 0);
    for (let x = 20; x <= 164; x += 2) touch("move", x, x);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    expect(sidebar.style.transform).toBe("");
    paint();
    expect(sidebar.style.transform).toBe("translateX(-150px)");
    expect(document.body.style.getPropertyValue("--drawer-progress")).toBe("0.5");
    touch("move", 180, 190);
    touch("up", 180, 192);
    paint();
    expect(sidebar.style.transform).toBe("");
    expect(document.body.style.getPropertyValue("--drawer-progress")).toBe("");
    expect(sidebar.classList.contains("active")).toBe(true);
    expect(document.activeElement.id).toBe("sidebarToggleInner");
    expect(errors).toEqual([]);
  });

  it("moves only History on the iPhone and takes a tap immediately after the swipe", async () => {
    const { sidebar, document, touch, paint } = await touchDrawer();
    document.documentElement.classList.add("native-tabs-ready");
    touch("down", 4, 0);
    touch("move", 164, 20);
    paint();
    expect(sidebar.style.transform).toBe("translateX(-150px)");
    expect(document.body.style.getPropertyValue("--drawer-progress")).toBe("");
    touch("up", 164, 40);
    expect(sidebar.classList.contains("active")).toBe(true);
    const button = document.getElementById("sidebarToggleInner");
    button.dispatchEvent(new document.defaultView.Event("pointerdown", { bubbles: true }));
    button.click();
    expect(sidebar.classList.contains("active")).toBe(false);
  });

  // Safari, once nothing was tapped before: the ring stood in the open menu.
  it("shows no keyboard ring for a swipe, but still one for the keyboard", async () => {
    const { sidebar, document, touch } = await touchDrawer();
    const close = document.getElementById("sidebarToggleInner"), focus = vi.spyOn(close, "focus");
    touch("down", 4, 0);
    touch("move", 180, 20);
    touch("up", 180, 40);
    expect(sidebar.classList.contains("active")).toBe(true);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true, focusVisible: false });
    document.body.click(); // The swipe swallows the click that comes with it.
    close.click();
    document.getElementById("toggleSidebarButton").click();
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it("picks up a moving panel at its visible edge and cancels without a stale frame", async () => {
    const { sidebar, touch, paint } = await touchDrawer(70);
    touch("down", 4, 0);
    touch("move", 64, 20);
    paint();
    expect(sidebar.style.transform).toBe("translateX(-180px)");
    touch("move", 194, 30);
    touch("cancel", 194, 40);
    paint();
    expect(sidebar.style.transform).toBe("");
    expect(sidebar.classList.contains("active")).toBe(false);
  });

  it("ignores an old flick, but accepts one large sample even before the next paint", async () => {
    const { sidebar, touch } = await touchDrawer();
    touch("down", 4, 0);
    touch("move", 84, 16);
    touch("up", 84, 250);
    expect(sidebar.classList.contains("active")).toBe(false);
    touch("down", 4, 500);
    touch("move", 180, 520);
    touch("up", 180, 540);
    expect(sidebar.classList.contains("active")).toBe(true);
  });
});
