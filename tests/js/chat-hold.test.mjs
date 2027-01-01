/** The text in view stays where it is when something above it changes (static/js/chat-hold.js). */
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// A page of blocks under each other: a leaf is as tall as its data-h, a parent
// as its children. The window is 800 tall and the text begins 100 below its top.
function boot({ native = true, body, y = 0, glide = null } = {}) {
  let scrollY = y;
  const app = loadScripts(["static/js/chat-hold.js"], {
    body: `<main class="container" style="padding-top: 100px">${body}</main>`,
    before(window) {
      if (native) window.document.documentElement.classList.add("native-chat");
      window.innerHeight = 800;
      Object.defineProperty(window, "scrollY", { get: () => scrollY });
      const height = node => node.dataset.h !== undefined ? Number(node.dataset.h) : [...node.children].reduce((sum, child) => sum + height(child), 0);
      const top = node => {
        if (node.matches(".container, body, html")) return 0;
        let sum = top(node.parentElement);
        for (let before = node.previousElementSibling; before; before = before.previousElementSibling) sum += height(before);
        return sum;
      };
      window.HTMLElement.prototype.getBoundingClientRect = function () {
        const at = top(this) - scrollY + Number(this.dataset.drawn || 0);
        return { top: at, bottom: at + height(this), height: height(this) };
      };
      window.HTMLElement.prototype.getClientRects = function () { return this.isConnected ? [{}] : []; };
      Object.defineProperty(window.HTMLElement.prototype, "offsetTop", { get() { return top(this); } });
      Object.defineProperty(window.document.documentElement, "scrollHeight", { get: () => height(window.document.querySelector(".container")) });
      window.App = { chatScroll: { holds: () => true, carry: vi.fn(shift => { scrollY += shift; }) }, ...(glide ? { threadGlide: glide } : {}) };
    },
  });
  const { window, document } = app, { App } = window;
  const node = id => document.getElementById(id);
  return { ...app, App, node, at: id => node(id).getBoundingClientRect().top, y: () => scrollY,
    scroll(to) { scrollY = to; window.dispatchEvent(new window.Event("scroll")); } };
}
const LONG = '<article id="old"><p id="a" data-h="900"></p><p id="b" data-h="300"></p></article><article id="new"><p id="c" data-h="400"></p><p id="d" data-h="2000"></p></article>';

describe("App.chatHold", () => {
  it("moves the page by what changed above the reader, before it is painted", () => {
    const { App, node, at, scroll, y, dom } = boot({ body: LONG });
    scroll(1000);
    const stood = at("c");
    node("a").dataset.h = 952;
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledWith(52);
    expect([at("c"), y()]).toEqual([stood, 1052]);
    node("a").dataset.h = 700;
    App.chatHold.check();
    expect(at("c")).toBe(stood);
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledTimes(2);
    dom.window.close();
  });

  it("takes the reader's own scrolling for no change of the page", () => {
    const { App, node, at, scroll, dom } = boot({ body: LONG });
    scroll(1000); scroll(1040); scroll(1010);
    expect(App.chatScroll.carry).not.toHaveBeenCalled();
    // Something grows while the page coasts on.
    node("a").dataset.h = 930;
    const before = at("c");
    scroll(1025);
    expect(App.chatScroll.carry).toHaveBeenCalledWith(30);
    expect(at("c")).toBe(before - 30 - 15);
    dom.window.close();
  });

  it("goes by text in view, not by a turn that only ends there", () => {
    const { App, node, scroll, dom } = boot({ body: '<article id="old"><p id="a" data-h="900"></p><p id="b" data-h="195"></p><i data-h="10"></i></article><p id="c" data-h="2000"></p>' });
    // Nothing of the turn begins in view; its own top stands still while it grows.
    scroll(1004);
    node("a").dataset.h = 960;
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledWith(60);
    dom.window.close();
  });

  it("goes by what stands under a picture that began above the window", () => {
    const { App, node, scroll, dom } = boot({ body: '<p data-h="900"></p><img id="picture" data-h="400"><p id="c" data-h="2000"></p>' });
    scroll(1000);
    node("picture").dataset.h = 370;
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledWith(-30);
    dom.window.close();
  });

  it("keeps the button under the finger while the text over it folds, though more comes into view above", () => {
    const body = '<article id="ask"><p id="text" data-h="1500"></p><button id="more" data-h="40"></button></article><p id="c" data-h="3000"></p>';
    const { App, node, at, scroll, window, dom } = boot({ body: '<p id="old" data-h="900"></p>' + body });
    let now = 1000;
    vi.spyOn(window.performance, "now").mockImplementation(() => now);
    scroll(2100);
    const stood = at("more");
    App.chatHold.stay(node("more"), 600);
    for (const height of [1300, 700, 300, 220]) {
      node("text").dataset.h = height;
      App.chatHold.check();
      expect(at("more")).toBe(stood);
    }
    // After that the first thing in view counts again.
    now += 700;
    App.chatHold.accept();
    node("text").dataset.h = 260;
    App.chatHold.check();
    expect(at("more")).toBe(stood + 40);
    dom.window.close();
  });

  it("adds nothing where the page was moved already, by its own code or by its end", () => {
    const { App, node, scroll, dom } = boot({ body: LONG });
    scroll(1000);
    node("a").dataset.h = 940;
    scroll(1040);
    expect(App.chatScroll.carry).not.toHaveBeenCalled();
    // The page got 200 shorter at its end; the browser gave back 150 of them.
    scroll(2840);
    node("a").dataset.h = 740;
    scroll(2640);
    expect(App.chatScroll.carry).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("leaves a glide alone, and a reader at the very top", () => {
    const { App, node, scroll, dom } = boot({ body: LONG });
    scroll(1000);
    node("c").dataset.drawn = 12;
    App.chatHold.check();
    node("c").dataset.drawn = 0;
    scroll(0);
    node("a").dataset.h = 950;
    App.chatHold.check();
    expect(App.chatScroll.carry).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("moves by the whole change while the text still glides to its place", () => {
    const { App, node, scroll, dom } = boot({ body: LONG });
    scroll(1000);
    node("c").dataset.drawn = 12;
    App.chatHold.accept();
    node("c").dataset.drawn = 3;
    node("a").dataset.h = 924;
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledWith(24);
    dom.window.close();
  });

  it("holds the text in a browser too while the page follows an answer: there the browser does not", () => {
    const { App, node, at, scroll, document, dom } = boot({ body: LONG, native: false });
    document.body.classList.add("chat-scroll-attached");
    scroll(1000);
    const stood = at("c");
    node("a").dataset.h = 908;
    App.chatHold.check();
    expect(App.chatScroll.carry).toHaveBeenCalledWith(8);
    expect(at("c")).toBe(stood);
    dom.window.close();
  });

  it("does nothing in a browser that holds the text itself, and while the chat places the page", () => {
    const web = boot({ body: LONG, native: false });
    web.scroll(1000);
    web.node("a").dataset.h = 950;
    web.App.chatHold.check();
    expect(web.App.chatScroll.carry).not.toHaveBeenCalled();
    web.dom.window.close();
    const { App, node, scroll, dom } = boot({ body: LONG });
    scroll(1000);
    App.chatScroll.holds = () => false;
    node("a").dataset.h = 950;
    App.chatHold.check();
    App.chatScroll.holds = () => true;
    App.chatHold.check();
    expect(App.chatScroll.carry).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("opens the room for a line over a message above it, so the message stays", () => {
    const glide = { fits: () => true, run: vi.fn((_, change) => change()) };
    const { App, node, at, scroll, dom } = boot({ body: '<p data-h="1500"></p><div id="ask"><b id="line" data-h="0"></b><p id="bubble" data-h="50"></p></div><p data-h="2000"></p>', glide });
    scroll(1200);
    const stood = at("bubble");
    App.chatHold.keep(node("bubble"), () => { node("line").dataset.h = 52; });
    expect(at("bubble")).toBe(stood);
    expect(glide.run).toHaveBeenCalledOnce();
    // Out of view it is a change above the reader like any other.
    scroll(2000);
    App.chatHold.keep(node("bubble"), () => { node("line").dataset.h = 0; });
    expect(glide.run).toHaveBeenCalledOnce();
    dom.window.close();
  });
});
