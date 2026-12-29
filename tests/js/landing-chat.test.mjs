import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/landing-chat.js"), "utf8");

// Use the template's actual cues, captions and fallback links. Only the
// language-specific asset URLs would normally be filled in by Jinja.
const TEMPLATE = readFileSync(path.join(ROOT, "templates/landing.html"), "utf8");
const FILM = TEMPLATE.match(/<section class="lc-films"[\s\S]*?<\/section>/)[0]
  .replaceAll(/{{ asset_url\(base ~ '([^']+)'\) }}/g, "demo$1");
const PAGE = '<a href="#picture">Picture</a>' + FILM + `
  <nav class="site-nav"><div class="nav-links"><a href="#product">Product</a><a href="#harness">Demo</a></div>
    <a class="film-lang" href="?lang=de">DE</a></nav>
  <section class="scene" id="websites" data-example="pictures"></section>`;

// jsdom supplies neither video playback nor intersection events.
function page({ reduced = false, saveData = false, hash = "", ready = true, phone = false } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${PAGE}</body></html>`, {
    url: "https://consens.io/" + hash, runScripts: "dangerously", pretendToBeVisual: true,
  });
  const { window } = dom;
  const observers = [];
  const timers = new Set();
  window.IntersectionObserver = class {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.targets = new Set();
      observers.push(this);
    }
    observe(element) { this.targets.add(element); }
    unobserve(element) { this.targets.delete(element); }
    disconnect() { this.targets.clear(); }
  };
  window.setTimeout = fn => { timers.add(fn); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  const motion = Object.assign(new window.EventTarget(), { matches: reduced });
  const upright = Object.assign(new window.EventTarget(), { matches: phone, media: "(max-width: 720px)" });
  window.matchMedia = query => query.includes("reduced-motion") ? motion : upright;
  window.navigator.connection = { saveData };
  const videos = [...window.document.querySelectorAll("video")];
  for (const video of videos) {
    Object.defineProperty(video, "paused", { value: true, writable: true });
    Object.defineProperty(video, "duration", { value: 52 });
    Object.defineProperty(video, "readyState", { value: ready ? 1 : 0, writable: true });
    video.play = async () => { video.paused = false; video.dispatchEvent(new window.Event("playing")); };
    video.pause = () => { video.paused = true; video.dispatchEvent(new window.Event("pause")); };
    video.load = () => { video.currentTime = 0; };
  }
  const script = window.document.createElement("script");
  script.textContent = SCRIPT;
  window.document.head.appendChild(script);
  const settle = () => { for (const fn of timers) fn(); timers.clear(); };
  const view = (...ratios) => observers[0].callback(ratios.map((ratio, i) => ({
    target: videos[i].closest(".lc-device"), isIntersecting: ratio > 0, intersectionRatio: ratio,
  })));
  return { window, document: window.document, videos, view, settle, motion, upright };
}

describe("landing movie", () => {
  it("keeps the picture example on a language switch even without a navigation link", () => {
    const { document, window } = page();
    document.querySelector(".scene").getBoundingClientRect = () => ({ top: 54, bottom: 900 });
    const nav = document.createElement("script");
    nav.textContent = readFileSync(path.join(ROOT, "static/js/public-nav.js"), "utf8");
    document.head.appendChild(nav);
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    const language = document.querySelector(".film-lang");
    language.addEventListener("click", event => event.preventDefault());
    language.click();
    expect(language.hash).toBe("#pictures");
    document.querySelector(".scene").getBoundingClientRect = () => ({ top: 950, bottom: 1500 });
    document.getElementById("harness").getBoundingClientRect = () => ({ top: 54, bottom: 900 });
    window.dispatchEvent(new window.Event("pageshow"));
    document.querySelector("[data-chapter=picture]").click();
    language.click();
    expect(language.hash).toBe("#picture");
    window.close();
  });

  it("tracks presented video frames only while the seek bar can be seen", () => {
    for (const phone of [false, true]) {
      const { window, document, videos: [movie], view, settle } = page({ phone });
      const callbacks = new Set();
      movie.requestVideoFrameCallback = fn => { callbacks.add(fn); return fn; };
      movie.cancelVideoFrameCallback = fn => callbacks.delete(fn);
      view(.9);
      settle();
      movie.dispatchEvent(new window.Event("loadedmetadata"));
      movie.dispatchEvent(new window.Event("playing"));
      expect(callbacks.size).toBe(phone ? 0 : 1);
      if (!phone) {
        const [present] = callbacks;
        callbacks.delete(present);
        movie.currentTime = 13;
        present();
        const slider = document.querySelector("input");
        expect(slider.style.getPropertyValue("--progress")).toBe("0.25");
        expect(slider.valueAsNumber).toBe(13);
        expect(callbacks.size).toBe(1);
      }
      view(0);
      expect(callbacks.size).toBe(0);
      window.close();
    }
  });

  it("avoids loading on a fast scroll and respects an explicit pause", () => {
    const { videos: [movie], view, settle } = page();
    view(.8);
    view(0);
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    view(.9);
    settle();
    expect(movie.getAttribute("src")).toBe("demo-light.mp4");
    expect(movie.paused).toBe(false);
    expect(movie.muted).toBe(true);
    view(0);
    expect(movie.paused).toBe(true);
    view(.9);
    settle();
    expect(movie.paused).toBe(false);
    movie.click();
    view(0);
    view(.9);
    settle();
    expect(movie.paused).toBe(true);
  });

  it("keeps the playback position and explicit pause on theme change", async () => {
    const { document, videos: [movie], view, settle } = page();
    view(.85);
    settle();
    document.querySelectorAll(".lc-chapters button")[3].click();
    expect(movie.currentTime).toBe(26);
    movie.click();
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    expect(movie.getAttribute("src")).toBe("demo-dark.mp4");
    expect(movie.currentTime).toBe(26);
    expect(movie.paused).toBe(true);
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("demo-dark.mp4");
  });

  it("plays the upright cut on a phone and keeps the moment when it is turned", async () => {
    const { document, window, videos: [movie], view, settle, upright } = page({ phone: true });
    const posters = () => [...document.querySelectorAll("source")].filter(el => el.media !== "not all").map(el => el.getAttribute("srcset"));
    expect(posters()).toEqual(["demo-tall-light.webp"]);
    view(.85);
    settle();
    expect(movie.getAttribute("src")).toBe("demo-tall-light.mp4");
    document.querySelectorAll(".lc-chapters button")[1].click();
    upright.matches = false;
    upright.dispatchEvent(new window.Event("change"));
    expect(movie.getAttribute("src")).toBe("demo-light.mp4");
    expect(movie.currentTime).toBe(11);
    upright.matches = true;
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    expect(movie.getAttribute("src")).toBe("demo-tall-dark.mp4");
    expect(posters()).toEqual(["demo-tall-dark.webp", "demo-dark.webp"]);
  });

  it("keeps the active caption in sync through seeks, deep links and the loop", () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    const tabs = document.querySelectorAll(".lc-chapters button");
    tabs[2].click();
    expect(movie.currentTime).toBe(19);
    expect(movie.getAttribute("aria-labelledby")).toBe("refinement-title");
    window.location.hash = "notes";
    window.dispatchEvent(new window.Event("hashchange"));
    expect(movie.currentTime).toBe(11);
    expect(tabs[1].getAttribute("aria-pressed")).toBe("true");
    expect(movie.getAttribute("aria-describedby")).toBe("notes-summary");
    for (const [time, index] of [[50, 4], [51.4, 0], [51.9, 0], [0, 0]]) {
      movie.currentTime = time;
      movie.dispatchEvent(new window.Event("timeupdate"));
      expect(tabs[index].getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("leaves reduced motion and data saver viewers in control of playback and seeking", () => {
    for (const mode of [{ reduced: true }, { saveData: true }]) {
      const { window, document, videos: [movie], view, settle } = page(mode);
      view(.9);
      settle();
      expect(movie.hasAttribute("src")).toBe(false);
      document.querySelector(".lc-toggle").click();
      expect(movie.paused).toBe(false);
      movie.dispatchEvent(new window.Event("loadedmetadata"));
      const slider = document.querySelector("input");
      expect(slider.disabled).toBe(false);
      slider.value = "47";
      slider.dispatchEvent(new window.Event("input"));
      expect(movie.currentTime).toBe(47);
      expect(document.querySelector(".lc-clock").textContent).toBe("0:05");
    }
  });

  it("waits for metadata on a deep link with data saver", () => {
    const { document, window, videos: [movie], view, settle } =
      page({ hash: "#picture", ready: false, saveData: true });
    view(.8);
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    expect(document.querySelector(".lc-caption[aria-hidden=false] h2").id).toBe("picture-title");
    document.querySelector(".lc-toggle").click();
    movie.readyState = 1;
    movie.dispatchEvent(new window.Event("loadedmetadata"));
    expect(movie.currentTime).toBe(26);
    expect(document.querySelector("[data-chapter=picture]").dataset.clock).toBe("0:26");
    document.querySelector("[data-chapter=notes]").click();
    expect(movie.getAttribute("aria-labelledby")).toBe("notes-title");
    document.querySelector('a[href="#picture"]').click();
    expect(movie.currentTime).toBe(26);
  });

  it("keeps summaries and fallback links accessible if loading fails", async () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    movie.pause();
    movie.dispatchEvent(new window.Event("error"));
    expect(document.querySelector(".lc-interactive")).toBeNull();
    expect(document.querySelector(".lc-caption[aria-hidden]")).toBeNull();
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("demo-light.mp4");
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    settle();
    expect(movie.getAttribute("src")).toBe("demo-dark.mp4");
    expect(document.querySelectorAll(".lc-caption[aria-hidden=false]")).toHaveLength(1);
  });

  it("pauses when the page is hidden or the viewer turns on reduced motion", () => {
    const { document, window, videos: [movie], view, settle, motion } = page();
    view(.8);
    settle();
    expect(movie.paused).toBe(false);
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new window.Event("visibilitychange"));
    expect(movie.paused).toBe(true);
    Object.defineProperty(document, "hidden", { value: false });
    document.dispatchEvent(new window.Event("visibilitychange"));
    settle();
    expect(movie.paused).toBe(false);
    motion.matches = true;
    motion.dispatchEvent(new window.Event("change"));
    settle();
    expect(movie.paused).toBe(true);
    document.querySelector("[data-chapter=notes]").click();
    expect(movie.paused).toBe(false);
  });
});
