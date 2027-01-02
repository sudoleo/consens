import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const windows = [];
afterEach(() => windows.splice(0).forEach(window => window.close()));

const TURN = (text, top) => `<article class="thread-history-turn"><div class="thread-history-question" data-top="${top}"><div data-question="${text}">${text}</div></div></article>`;

async function boot({ wide = true, turns = [["One", -900], ["Two", -300], ["Three", 200]], body = "", observe } = {}) {
  const env = loadScripts(["static/js/chat-outline.js"], {
    body: `<main id="appMain"><div id="threadHistory">${turns.map(turn => TURN(...turn)).join("")}</div>
      <div id="threadAsk" data-top="1500"><div id="threadAskText" data-question="Four">Four</div></div></main>`,
    before(window) {
      window.document.body.className = body;
      window.matchMedia = () => ({ matches: wide, addEventListener() {} });
      window.innerHeight = 800;
      if (observe) window.ResizeObserver = class { constructor(callback) { observe(callback); } observe() {} };
      window.scrollTo = vi.fn();
      window.App = { t: text => text };
      window.Element.prototype.getBoundingClientRect = function () { return { top: Number(this.dataset.top || 0) }; };
    },
  });
  windows.push(env.window);
  const { document } = env.window;
  const settled = () => new Promise(resolve => setTimeout(resolve, 40));
  await settled();
  return { ...env, document, settled, nav: () => document.querySelector(".chat-outline"), lines: () => [...document.querySelectorAll(".chat-outline button")] };
}

it("names every question of a long chat and marks the one being read", async () => {
  const { lines, document, settled, nav } = await boot();
  expect(lines().map(line => line.textContent)).toEqual(["One", "Two", "Three", "Four"]);
  expect(lines().map(line => line.getAttribute("aria-current"))).toEqual([null, null, "true", null]);
  // Bright are the two whose question or answer is on the screen.
  expect(lines().map(line => line.classList.contains("is-seen"))).toEqual([false, true, true, false]);
  // Earlier messages join at the top, a shorter chat has no lines.
  const history = document.getElementById("threadHistory");
  history.insertAdjacentHTML("afterbegin", TURN("Zero", -2000));
  await settled();
  expect(lines()[0].textContent).toBe("Zero");
  history.replaceChildren();
  await settled();
  expect(nav().hidden).toBe(true);
});

it("goes to a question and closes after a click", async () => {
  const { window, lines, document } = await boot();
  lines()[1].focus();
  lines()[1].dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  expect(document.activeElement).toBe(document.body);
  lines()[3].dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 1428, behavior: "auto" });
});

it("lists the messages that are not built yet and builds the one a click asks for", async () => {
  const { window, lines, document, settled } = await boot({ turns: [["Three", 200]], body: "" });
  const reach = vi.fn(async id => {
    document.getElementById("threadHistory").insertAdjacentHTML("afterbegin", TURN("Two", -700).replace("<article", `<article data-turn-id="${id}"`));
    return true;
  });
  window.CSS = { escape: value => value };
  window.App.followup = { waitingTurns: () => (reach.mock.calls.length ? [{ id: "a", question: "One" }] : [{ id: "a", question: "One" }, { id: "b", question: " Two\n" }]), reach };
  window.App.chatScroll = { returnTo: vi.fn(), opened: vi.fn() };
  window.App.runRegistry = { getSelectedConversationIdentity: () => ({ bookmarkId: "chat" }) };
  window.App.chatOutline.draw();
  expect(lines().map(line => line.textContent)).toEqual(["One", "Two", "Three", "Four"]);
  window.scrollY = 1000;
  lines()[1].dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  await settled();
  expect(reach).toHaveBeenCalledWith("b");
  const [place, chat] = window.App.chatScroll.returnTo.mock.calls[0];
  expect([place(), chat]).toEqual([228, "chat"]);
  expect(window.App.chatScroll.opened).toHaveBeenCalledTimes(1);
  expect(lines().map(line => line.textContent)).toEqual(["One", "Two", "Three", "Four"]);
});

it.each([["a narrow window or a finger", { wide: false }], ["a short chat", { turns: [["One", 0]] }], ["the start screen", { body: "is-hero" }]])("is not there with %s", async (_, options) => {
  expect((await boot(options)).nav()).toBeNull();
});

it("stands at the page's own width, which a dialog over it leaves as it is", async () => {
  // Chrome counts the room of a scrollbar into 100vw while a dialog locks the page.
  let measure;
  const { window, nav } = await boot({ observe: callback => { measure = callback; } });
  let width = 1553;
  Object.defineProperty(window.document.body, "clientWidth", { get: () => width });
  measure();
  expect(nav().style.getPropertyValue("--outline-page")).toBe("1553px");
  width = 1200;
  measure();
  expect(nav().style.getPropertyValue("--outline-page")).toBe("1200px");
});

it("waits for a deliberate hover, cancels passing over it and closes without motion when requested", async () => {
  const { window, nav } = await boot();
  const list = nav().firstChild;
  const enter = () => list.dispatchEvent(new window.Event("pointerenter"));
  const leave = () => list.dispatchEvent(new window.Event("pointerleave"));
  const open = () => list.classList.contains("is-open");
  const later = vi.spyOn(window, "setTimeout");
  const cancel = vi.spyOn(window, "clearTimeout");
  enter();
  expect(open()).toBe(false);
  expect(later.mock.calls.at(-1)[1]).toBe(160);
  const timer = later.mock.results.at(-1).value;
  leave();
  expect(cancel).toHaveBeenCalledWith(timer);
  enter();
  later.mock.calls.at(-1)[0]();
  expect(open()).toBe(true);
  leave();
  expect(open()).toBe(false);
});

it("stands at the page's own width, which a dialog over it leaves as it is", async () => {
  // Chrome counts the room of a scrollbar into 100vw while a dialog locks the page.
  let measure;
  const { window, nav } = await boot({ observe: callback => { measure = callback; } });
  let width = 1553;
  Object.defineProperty(window.document.body, "clientWidth", { get: () => width });
  measure();
  expect(nav().style.getPropertyValue("--outline-page")).toBe("1553px");
  width = 1200;
  measure();
  expect(nav().style.getPropertyValue("--outline-page")).toBe("1200px");
});
