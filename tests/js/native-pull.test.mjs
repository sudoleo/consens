import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// iOS moves the list: here its scroll positions are written by hand.
function lists({ app = true, account = true, refresh = async () => true, renew = async () => true } = {}) {
  const asked = { refresh: vi.fn(refresh), renew: vi.fn(renew) };
  const { window, document } = loadScripts(["static/js/native-pull.js"], {
    body: `<aside id="appSidebar" class="active"><div class="sidebar-content"><p id="row"></p></div></aside>
      <main id="watchDashboard" class="watch-page"><div class="watch-page-inner"><p id="watch"></p></div></main>
      <main id="projectPage" class="watch-page"><div class="watch-page-inner"><p id="chat"></p></div></main>`,
    before(window) {
      if (app) window.document.documentElement.classList.add("native-tabs-ready");
      window.auth = { currentUser: account ? {} : null };
      window.App = { haptic: vi.fn(), showPopup: vi.fn(), accountLine: { refresh: asked.refresh },
        watchDashboard: { renew: asked.renew } };
    },
  });
  const touch = (type, id, fingers = 1) => {
    const event = new window.Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", { value: type === "touchstart" ? Array(fingers).fill({}) : [] });
    document.getElementById(id).dispatchEvent(event);
  };
  const list = document.querySelector(".sidebar-content");
  const scroll = top => {
    Object.defineProperty(list, "scrollTop", { configurable: true, value: top });
    Object.defineProperty(window, "scrollY", { configurable: true, value: top });
    list.dispatchEvent(new window.Event("scroll"));
  };
  return { window, document, asked, touch, scroll, ring: () => document.querySelector(".native-pull") };
}

describe("a list of the iPhone app pulled down", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks once it is far enough, and keeps the ring until the answer is there", async () => {
    let answer;
    const { window, document, asked, touch, scroll, ring } = lists({ refresh: () => new Promise(resolve => { answer = resolve; }) });
    touch("touchstart", "row");
    scroll(-42);
    expect(ring().style.getPropertyValue("--pull")).toBe("0.500");
    expect(asked.refresh).not.toHaveBeenCalled();
    scroll(-90);
    scroll(-120);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.refresh).toHaveBeenCalledTimes(1);
    expect(window.App.haptic).toHaveBeenCalledTimes(1);
    expect(ring().classList.contains("is-held")).toBe(false);
    touch("touchend", "row");
    scroll(0);
    expect(ring().classList.contains("is-held")).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ring()).not.toBeNull();
    answer(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(ring()).toBeNull();
    expect(window.App.showPopup).not.toHaveBeenCalled();
    expect(document.querySelector(".sidebar-content").firstElementChild.id).toBe("row");
  });

  it("lets go of a short pull without asking", () => {
    const { asked, touch, scroll, ring } = lists();
    touch("touchstart", "row");
    scroll(-60);
    touch("touchend", "row");
    // Springing back is no pull, however far it began.
    scroll(-20);
    scroll(0);
    expect(ring()).toBeNull();
    expect(asked.refresh).not.toHaveBeenCalled();
  });

  it("says so when nobody answered", async () => {
    const { window, document, asked, touch, scroll } = lists({ renew: async () => false });
    document.getElementById("appSidebar").classList.remove("active");
    touch("touchstart", "watch");
    scroll(-100);
    touch("touchend", "watch");
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked.renew).toHaveBeenCalledTimes(1);
    expect(asked.refresh).not.toHaveBeenCalled();
    expect(window.App.showPopup).toHaveBeenCalledWith("This list couldn’t be refreshed. Try again.");
  });

  it.each([["a browser", { app: false }], ["a guest", { account: false }], ["two fingers", {}, "row", 2],
    ["a page that is no list", {}, "chat"]])("leaves %s alone", (_, options, id = "row", fingers = 1) => {
    const { document, touch, scroll, ring } = lists(options);
    if (id === "chat") document.getElementById("appSidebar").classList.remove("active");
    touch("touchstart", id, fingers);
    scroll(-120);
    expect(ring()).toBeNull();
  });

  it("leaves a list alone that was not at its top", () => {
    const { touch, scroll, ring } = lists();
    scroll(300);
    touch("touchstart", "row");
    scroll(-120);
    expect(ring()).toBeNull();
  });
});
