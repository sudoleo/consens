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
const PAGE = '<a href="#watch">Watches</a>' + FILM;

// jsdom supplies neither video playback nor intersection events.
function page({ reduced = false, phone = false, saveData = false, hash = "", ready = true } = {}) {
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
  const mobile = Object.assign(new window.EventTarget(), { matches: phone });
  const motion = Object.assign(new window.EventTarget(), { matches: reduced });
  window.matchMedia = query => query.includes("reduce") ? motion : mobile;
  window.navigator.connection = { saveData };
  const videos = [...window.document.querySelectorAll("video")];
  for (const video of videos) {
    Object.defineProperty(video, "paused", { value: true, writable: true });
    Object.defineProperty(video, "duration", { value: 85 });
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
  return { window, document: window.document, videos, view, settle, mobile, motion };
}

describe("landing movie", () => {
  it("avoids loading on a fast scroll and respects an explicit pause", () => {
    const { videos: [movie], view, settle } = page();
    view(.8);
    view(0);
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    view(.9);
    settle();
    expect(movie.getAttribute("src")).toBe("demo.mp4");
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

  it("preserves the chapter on rotation with the timing of the other cut", () => {
    const { document, window, mobile, videos: [movie], view, settle } = page({ phone: true });
    view(.85);
    settle();
    expect(movie.getAttribute("src")).toBe("demo-phone.mp4");
    document.querySelectorAll(".lc-chapters button")[3].click();
    expect(movie.currentTime).toBe(59);
    mobile.matches = false;
    mobile.dispatchEvent(new window.Event("change"));
    settle();
    movie.dispatchEvent(new window.Event("loadedmetadata"));
    expect(movie.currentTime).toBe(65);
    expect(movie.getAttribute("src")).toBe("demo.mp4");
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("demo.mp4");
  });

  it.each([false, true])("only explains the visible Notes panel, phone=%s", phone => {
    const { document, window, mobile, videos: [movie], view, settle } = page({ phone });
    view(.9);
    settle();
    const active = () => [...document.querySelectorAll('.lc-explainer p[aria-hidden="false"]')].map(el => el.textContent);
    const tick = time => {
      movie.currentTime = time;
      movie.dispatchEvent(new window.Event("timeupdate"));
      return active();
    };
    expect(tick(21)).toEqual([]);
    expect(tick(24)).toEqual(phone ? [expect.stringContaining("Notes")] : []);
    expect(tick(29)).toEqual(phone ? [] : [expect.stringContaining("Notes")]);
    expect(tick(31)).toEqual([]);
    expect(tick(phone ? 50 : 59)).toEqual([expect.stringContaining("source")]);
    expect(tick(phone ? 55 : 64)).toEqual([]);
    expect(tick(0)).toEqual([]);
    const slider = document.querySelector(".lc-film input");
    slider.value = phone ? 24 : 29;
    slider.dispatchEvent(new window.Event("input"));
    expect(active()).toEqual([expect.stringContaining("Notes")]);
    mobile.matches = !phone;
    mobile.dispatchEvent(new window.Event("change"));
    expect(active()).toEqual([]);
  });

  it("keeps the active caption in sync through seeks, Watch links and the loop", () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    const tabs = document.querySelectorAll(".lc-chapters button");
    tabs[2].click();
    expect(movie.currentTime).toBe(46);
    expect(movie.getAttribute("aria-labelledby")).toBe("sources-title");
    window.location.hash = "watch";
    window.dispatchEvent(new window.Event("hashchange"));
    expect(movie.currentTime).toBe(33.5);
    expect(document.getElementById("watch").hasAttribute("data-current")).toBe(true);
    expect(tabs[1].getAttribute("aria-pressed")).toBe("true");
    expect(movie.getAttribute("aria-describedby")).toBe("watch-summary");
    for (const [time, index] of [[84, 3], [84.3, 0], [84.95, 0], [0, 0]]) {
      movie.currentTime = time;
      movie.dispatchEvent(new window.Event("timeupdate"));
      expect(tabs[index].getAttribute("aria-pressed")).toBe("true");
      expect(document.getElementById("watch").hasAttribute("data-current")).toBe(false);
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
      slider.value = "80";
      slider.dispatchEvent(new window.Event("input"));
      expect(movie.currentTime).toBe(80);
      expect(document.querySelector(".lc-clock").textContent).toBe("0:05");
    }
  });

  it.each([false, true])("waits for metadata on a deep link with data saver, phone=%s", phone => {
    const { document, window, videos: [movie], view, settle } =
      page({ phone, hash: "#watch", ready: false, saveData: true });
    view(.8);
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    expect(document.querySelector(".lc-caption[aria-hidden=false] h2").id).toBe("watch-title");
    document.querySelector(".lc-toggle").click();
    movie.readyState = 1;
    movie.dispatchEvent(new window.Event("loadedmetadata"));
    expect(movie.currentTime).toBe(phone ? 31.5 : 33.5);
    expect(document.querySelector("[data-chapter=watch]").dataset.clock).toBe("0:" + (phone ? 31 : 33));
    document.querySelector("[data-chapter=sources]").click();
    expect(movie.getAttribute("aria-labelledby")).toBe("sources-title");
    // Selecting the same fragment again does not dispatch hashchange.
    document.querySelector('a[href="#watch"]').click();
    expect(movie.currentTime).toBe(phone ? 31.5 : 33.5);
  });

  it("keeps every summary available on a failed load and recovers when the format changes", () => {
    const { document, window, mobile, videos: [movie], view, settle } = page();
    view(.9);
    movie.dispatchEvent(new window.Event("error"));
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    expect(document.querySelector(".lc-interactive")).toBeNull();
    expect(document.querySelector(".lc-caption[aria-hidden]")).toBeNull();
    expect(document.querySelector(".lc-fallback-phone").getAttribute("href")).toBe("demo-phone.mp4");
    mobile.matches = true;
    mobile.dispatchEvent(new window.Event("change"));
    settle();
    expect(movie.getAttribute("src")).toBe("demo-phone.mp4");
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
    document.querySelector("[data-chapter=watch]").click();
    expect(movie.paused).toBe(false);
  });
});
