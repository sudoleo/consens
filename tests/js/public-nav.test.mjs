import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/public-nav.js"), "utf8");

const NAV = `
<nav class="site-nav lp-nav">
  <a href="/" class="brand">consens.io</a>
  <div class="nav-links">
    <a href="/#harness">Film</a>
    <a href="/#websites">Examples</a>
    <a href="/#models">Models</a>
  </div>
  <a id="navCtaButton" href="/app" class="nav-cta">Open app</a>
    <details class="nav-menu">
      <summary aria-label="Menu"></summary>
      <div class="nav-menu-panel"><a href="/#websites">Examples</a><a href="/topics">Topics</a></div>
    </details>
</nav>
<main id="main"><p>Text</p><header id="product"></header><section id="harness"></section><section id="websites"><article id="watch"></article></section>
  <section id="more"></section><section id="models"></section></main><p id="outside">Text</p>`;

function page({ url = "https://consens.io/about", reduced = true, readyState = "interactive" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${NAV}</body></html>`, {
    url, runScripts: "dangerously", pretendToBeVisual: true,
  });
  const { window } = dom;
  window.requestAnimationFrame = (fn) => { fn(0); return 1; };
  window.matchMedia = (query) => ({
    matches: reduced && query.includes("reduce"),
    addEventListener() {},
  });
  if (readyState) Object.defineProperty(window.document, "readyState", { value: readyState, configurable: true });
  const script = window.document.createElement("script");
  script.textContent = SCRIPT;
  window.document.head.appendChild(script);
  return window;
}

describe("public navigation (Apple-Audit I3, L1)", () => {
  it("closes the menu on a tap beside it, on a link in it and on Escape", () => {
    const window = page();
    const { document } = window;
    const menu = document.querySelector(".nav-menu");

    menu.open = true;
    document.getElementById("outside").click();
    expect(menu.open).toBe(false);

    menu.open = true;
    document.querySelector(".nav-menu-panel a[href='/topics']").addEventListener("click", (event) => event.preventDefault());
    document.querySelector(".nav-menu-panel a[href='/topics']").click();
    expect(menu.open).toBe(false);

    menu.open = true;
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(menu.querySelector("summary"));
  });

  it("closes on a real scroll, not on the nudge of a tap", () => {
    const window = page();
    const menu = window.document.querySelector(".nav-menu");
    menu.querySelector("summary").click();
    menu.open = true;
    Object.defineProperty(window, "scrollY", { value: 10, configurable: true });
    window.dispatchEvent(new window.Event("scroll"));
    expect(menu.open).toBe(true);
    Object.defineProperty(window, "scrollY", { value: 80, configurable: true });
    window.dispatchEvent(new window.Event("scroll"));
    expect(menu.open).toBe(false);
  });

  it("leaves with a movement before it closes", () => {
    vi.useFakeTimers();
    try {
      const window = page({ reduced: false });
      const menu = window.document.querySelector(".nav-menu");
      menu.open = true;
      window.document.getElementById("outside").click();
      expect(menu.classList.contains("is-closing")).toBe(true);
      expect(menu.open).toBe(true);
      vi.advanceTimersByTime(300);
      expect(menu.open).toBe(false);
      expect(menu.classList.contains("is-closing")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a second tap reverses the close and cancels the fallback", () => {
    vi.useFakeTimers();
    try {
      const window = page({ reduced: false });
      const menu = window.document.querySelector(".nav-menu");
      menu.open = true;
      const button = menu.querySelector("summary");
      button.click();
      expect(menu.classList.contains("is-closing")).toBe(true);
      button.click();
      expect(menu.classList.contains("is-closing")).toBe(false);
      vi.advanceTimersByTime(300);
      expect(menu.open).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches smooth scrolling on only after the page has loaded", () => {
    const window = page({ readyState: "interactive" });
    const root = window.document.documentElement;
    expect(root.classList.contains("is-scroll-smooth")).toBe(false);
    window.dispatchEvent(new window.Event("load"));
    expect(root.classList.contains("is-scroll-smooth")).toBe(true);
  });

  it("closes when keyboard focus leaves the menu", () => {
    const window = page();
    const menu = window.document.querySelector(".nav-menu");
    menu.open = true;
    menu.querySelector(".nav-menu-panel a").focus();
    expect(menu.open).toBe(true);
    window.document.getElementById("navCtaButton").focus();
    expect(menu.open).toBe(false);
  });

  const fill = (window, id) => {
    for (const part of window.document.querySelectorAll("#main > [id]")) {
      const box = part.id === id ? { top: 54, bottom: 900 } : { top: -900, bottom: -100 };
      part.getBoundingClientRect = () => box;
    }
    window.dispatchEvent(new window.Event("scroll"));
  };
  const current = window => Array.from(window.document.querySelectorAll(".site-nav a[aria-current]"), a => a.textContent);

  it("marks the chapter in view, in the bar and in the menu", () => {
    const window = page({ url: "https://consens.io/" });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    fill(window, "product");
    expect(current(window)).toEqual([]);
    fill(window, "harness");
    expect(current(window)).toEqual(["Film"]);
    fill(window, "websites");
    expect(current(window)).toEqual(["Examples", "Examples"]);
    fill(window, "models");
    expect(current(window)).toEqual(["Models"]);
  });

  it("remembers a chapter without a link of its own for the language switch", () => {
    const window = page({ url: "https://consens.io/" });
    fill(window, "more");
    expect(current(window)).toEqual([]);
    expect(window.document.querySelector(".site-nav").dataset.currentSection).toBe("more");
  });
});
