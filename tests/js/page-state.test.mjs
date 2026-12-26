import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// App.pageState mirrors what a part of the page is onto <html> and <body>.
// The one thing that can go wrong is a class that outlives its part: a page
// that no longer scrolls after its dialog is gone.
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

function page(body = "") {
  const loaded = loadScripts(["static/js/page-state.js"], {
    body: `<aside id="appSidebar" class="sidebar"></aside><button id="viewSwitchWatches"></button>${body}`,
    before(window) {
      // jsdom has no :modal; a dialog opened here stands for one. And it
      // reads no :not([…]) inside an :is() list.
      const query = window.Document.prototype.querySelector;
      window.Document.prototype.querySelector = function (selector) {
        return query.call(this, selector.replace(/^:is\((.*)\)$/s, "$1").replaceAll(":is(:modal)", "[open]").replaceAll("dialog:modal", "dialog[open]"));
      };
    },
  });
  const { document } = loaded.window;
  return { ...loaded, document, root: document.documentElement, body: document.body };
}

// A window closes with its test: what it still has to observe comes first.
afterEach(settled);

describe("App.pageState", () => {
  it("holds the page under every covering layer and lets go with it", async () => {
    const { document, root, body } = page(`
      <dialog class="modal"></dialog>
      <div class="claim-sheet-backdrop" hidden></div>
      <div class="memory-edit-backdrop" hidden></div>
      <div class="agent-google-overlay" hidden></div>
      <div data-popover></div>`);
    const layers = {
      dialog: [node => node.setAttribute("open", ""), node => node.removeAttribute("open")],
      "#appSidebar": [node => node.classList.add("active"), node => node.classList.remove("active")],
      ".claim-sheet-backdrop": [node => { node.hidden = false; }, node => { node.hidden = true; }],
      ".memory-edit-backdrop": [node => { node.hidden = false; }, node => { node.hidden = true; }],
      ".agent-google-overlay": [node => { node.hidden = false; }, node => { node.hidden = true; }],
      "[data-popover]": [node => node.setAttribute("data-sheet", "in"), node => node.setAttribute("data-sheet", "out")],
      body: [node => node.classList.add("agent-sidebar-sheet"), node => node.classList.remove("agent-sidebar-sheet")],
    };
    for (const [selector, [open, close]] of Object.entries(layers)) {
      const node = document.querySelector(selector);
      open(node);
      await settled();
      expect(root.classList.contains("is-held"), `${selector} open`).toBe(true);
      close(node);
      await settled();
      expect(root.classList.contains("is-held"), `${selector} closed`).toBe(false);
    }
    // One of two layers closing holds on.
    layers.dialog[0](document.querySelector("dialog"));
    layers["#appSidebar"][0](document.getElementById("appSidebar"));
    await settled();
    expect(body.classList.contains("has-dialog")).toBe(true);
    layers.dialog[1](document.querySelector("dialog"));
    await settled();
    expect(body.classList.contains("has-dialog")).toBe(false);
    expect(root.classList.contains("is-held")).toBe(true);
  });

  it("lets go of a layer that leaves with its node", async () => {
    const { document, root } = page(`<div id="host"><dialog class="modal"></dialog></div>`);
    document.querySelector("dialog").setAttribute("open", "");
    await settled();
    expect(root.classList.contains("is-held")).toBe(true);
    document.getElementById("host").replaceChildren();
    await settled();
    expect(root.classList.contains("is-held")).toBe(false);
  });

  it("does not search the document again as the chat scrolls and History updates its rows", async () => {
    const { window, document, root, body } = page('<div id="watchDashboard"></div>');
    await settled();
    const sidebar = document.getElementById("appSidebar");
    const scan = vi.spyOn(document, "querySelector");
    body.classList.add("chat-scroll-attached");
    await settled();
    sidebar.classList.add("is-dragging");
    await settled();
    expect(body.classList.contains("is-sidebar-dragged")).toBe(true);
    expect(scan).not.toHaveBeenCalled();
    sidebar.classList.remove("is-dragging");
    sidebar.classList.add("active");
    window.App.pageState.sync();
    expect(root.classList.contains("is-held")).toBe(true);
    scan.mockClear();
    await settled();
    for (let i = 0; i < 10; ++i) {
      sidebar.textContent = String(i);
      await Promise.resolve();
    }
    expect(scan).not.toHaveBeenCalled();
    sidebar.classList.remove("active");
    window.App.pageState.sync();
    expect(root.classList.contains("is-held")).toBe(false);
    scan.mockClear();
    await settled();
    expect(scan).not.toHaveBeenCalled();
  });

  it("follows the sidebar, and at once for code that measures in the same task", async () => {
    const { window, document, body } = page();
    const sidebar = document.getElementById("appSidebar");
    expect(body.classList.contains("is-sidebar-open")).toBe(true);
    sidebar.classList.add("collapsed");
    window.App.pageState.sync();
    expect(body.classList.contains("is-sidebar-open")).toBe(false);
    expect(body.classList.contains("is-sidebar-collapsed")).toBe(true);
    sidebar.classList.add("active");
    await settled();
    expect(body.classList.contains("is-sidebar-over")).toBe(true);
  });

  it("distinguishes typing in the composer from navigating by keyboard", () => {
    const { window, document, root } = page('<textarea id="questionInput"></textarea>');
    const field = document.getElementById("questionInput");
    const press = key => field.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
    const byPointer = () => root.hasAttribute("data-by-pointer");
    expect(byPointer()).toBe(true);
    press("a");
    press("Shift");
    expect(byPointer()).toBe(true);
    press("Tab");
    expect(byPointer()).toBe(false);
    field.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    expect(byPointer()).toBe(true);
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(byPointer()).toBe(false);
  });

  it("shows an answer's row to the keyboard, also when only a key turns the ring on", async () => {
    const { window, document } = page(`<div class="agent-answer"><button></button></div>`);
    const answer = document.querySelector(".agent-answer");
    let ring = false;
    const matches = window.Element.prototype.matches;
    window.Element.prototype.matches = function (selector) {
      return selector === ":focus-visible" ? ring && this === document.activeElement : matches.call(this, selector);
    };
    // Clicked: focused without a ring, so the row may fade.
    answer.firstChild.focus();
    expect(answer.classList.contains("has-key-focus")).toBe(false);
    ring = true;
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    expect(answer.classList.contains("has-key-focus")).toBe(true);
    answer.firstChild.remove();
    await settled();
    expect(answer.classList.contains("has-key-focus")).toBe(false);
  });

  it("forgets the focus of an element that was taken away", async () => {
    const { document } = page(`<div class="watch-page"><div class="wc"><input></div></div><textarea id="questionInput"></textarea>`);
    document.querySelector(".wc input").focus();
    expect(document.body.classList.contains("is-writing")).toBe(true);
    document.querySelector(".wc").remove();
    await settled();
    expect(document.body.classList.contains("is-writing")).toBe(false);
    document.getElementById("questionInput").focus();
    expect(document.body.classList.contains("is-writing")).toBe(true);
    await settled();
  });
});
