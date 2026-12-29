import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function boot(chats = ["a", "b", "c"], refuses = []) {
  const rows = chats.map(id => `<div class="bookmark" data-id="${id}"><p role="button" tabindex="0">Chat ${id}</p><button class="bookmark-menu-button"></button></div>`).join("");
  const settled = [], opened = [];
  let time = 1000;
  const { window, document } = loadScripts(["static/js/chat-settle.js"], { body: `<div id="bookmarksContainer">${rows}</div>`, before(window) {
    window.Element.prototype.getClientRects = () => [1];
    window.performance.now = () => time;
    window.App = { t: (text, values = {}) => text.replace(/{(\w+)}/g, (_, name) => values[name]), bookmarkUi: {
      canSettle: id => !refuses.includes(id),
      settleChats(ids, options) { settled.push([ids[0], options]); row(ids[0]).remove(); },
    } };
  } });
  const row = id => document.querySelector(`[data-id="${id}"]`);
  const check = id => row(id).querySelector(".bookmark-settle-button");
  // As the rows' own listeners do: a click beside the check opens the chat.
  document.addEventListener("click", event => { const at = event.target.closest(".bookmark"); if (at && !event.target.closest(".bookmark-settle-button")) opened.push(at.dataset.id); });
  const fire = (node, type, more = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...more });
    if (more.pointerType) Object.defineProperty(event, "pointerType", { value: more.pointerType });
    node.dispatchEvent(event);
    return event;
  };
  return { window, document, settled, opened, row, check, fire, later: ms => { time += ms; }, point: id => fire(row(id), "pointerover", { pointerType: "mouse" }) };
}

describe("App.chatSettle", () => {
  it("puts the check before the menu, once somebody points at a chat that can be settled", () => {
    const { check, row, point, fire } = boot(["a", "b"], ["b"]);
    expect(check("a")).toBeNull();
    fire(row("a"), "pointerover", { pointerType: "touch" });
    expect(check("a")).toBeNull();
    point("a");
    point("a");
    expect([...row("a").children].map(node => node.className)).toEqual(["", "bookmark-settle-button", "bookmark-menu-button"]);
    expect([check("a").title, check("a").getAttribute("aria-label")]).toEqual(["Settle", "Settle Chat a"]);
    point("b");
    expect([check("b"), row("b").hasAttribute("data-settles")]).toEqual([null, false]);
  });

  it("takes one chat for a double click, opens none, and has the next ready under the pointer", () => {
    const { check, row, point, fire, settled, opened, later } = boot();
    point("a");
    fire(check("a"), "click", { detail: 1 });
    expect(row("b").hasAttribute("data-near")).toBe(true);
    later(120);
    fire(check("b"), "click", { detail: 2 });
    fire(row("b"), "click", { detail: 1 });
    expect([settled, opened]).toEqual([[["a", { stay: true }]], []]);
    later(400);
    fire(check("b"), "click", { detail: 1 });
    expect(settled.map(([id]) => id)).toEqual(["a", "b"]);
    fire(row("c"), "pointermove");
    expect(row("c").hasAttribute("data-near")).toBe(false);
  });

  it("goes on to the next check with the keyboard, one chat for a key held down", () => {
    const { check, point, fire, settled, document, window } = boot();
    point("a");
    fire(check("a"), "click", { detail: 0 });
    expect(document.activeElement).toBe(check("b"));
    const held = new window.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    check("b").dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    fire(check("b"), "click", { detail: 0 });
    expect([settled.map(([id]) => id), document.activeElement === check("c")]).toEqual([["a", "b"], true]);
  });

  it("offers all of For you at its heading, but not what still wants something, nor one alone", () => {
    const states = { a: "done", b: "", c: "failed", d: "asking", e: "reminder", f: "done", g: "done" };
    const { window, document, settled, fire, opened } = boot(Object.keys(states), ["f"]);
    window.App.inbox = { standing: id => ({ state: states[id], reminder: id === "g" }) };
    window.App.bookmarkUi.settleChats = (ids, options) => settled.push([ids, options]);
    const heading = document.createElement("h3"), all = () => heading.querySelector("button");
    heading.textContent = "For you";
    document.getElementById("bookmarksContainer").prepend(heading);
    const rows = [...document.querySelectorAll(".bookmark")];
    window.App.chatSettle.head(heading, rows);
    window.App.chatSettle.head(heading, rows);
    expect([heading.childElementCount, all().textContent]).toEqual([1, "Settle all"]);
    states.a = "running";
    states.c = "done";
    fire(all(), "click", { detail: 1 });
    // Under the pointer stands another chat by now.
    fire(document.querySelector("[data-id=d]"), "click", { detail: 2 });
    expect([settled, opened]).toEqual([[[["b", "c"], { keyboard: false }]], []]);
    states.c = "failed";
    window.App.chatSettle.head(heading, rows);
    expect(all()).toBeNull();
  });
});
