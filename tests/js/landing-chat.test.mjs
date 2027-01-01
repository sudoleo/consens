import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/landing-chat.js"), "utf8");

// Use the template's actual cues, captions and fallback links. Only the
// language-specific asset URLs would normally be filled in by Jinja.
const TEMPLATE = readFileSync(path.join(ROOT, "templates/landing.html"), "utf8");
const FILM = TEMPLATE.match(/<section class="lc-chapter lc-films"[\s\S]*?<\/section>/)[0]
  .replaceAll(/{{ asset_url\(base ~ '([^']+)'\) }}/g, "demo$1").replaceAll("{{ film_language }}", "en");
const PAGE = `<nav class="site-nav"><div class="nav-links"><a href="#harness">Film</a><a href="#websites">Examples</a></div>
    <a class="film-lang" href="?lang=de">DE</a><button class="film-theme" hidden></button><a class="nav-cta" href="/app">Open app</a></nav>
  <main id="main"><header id="product"><a class="hero-film" href="#harness">Film</a></header>${FILM}
  <section id="websites"><a class="ride-link" href="/demo/sunday-ride">Site</a><a class="to-notes" href="#notes">Notes</a></section></main>`;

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
    Object.defineProperty(video, "duration", { value: 19.6 });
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

const steps = document => [...document.querySelectorAll(".lc-chapters button")];
const active = document => steps(document).findIndex(step => step.getAttribute("aria-current") === "step");
const filled = document => steps(document).map(step => Number(step.style.getPropertyValue("--progress")));

describe("landing movie", () => {
  it("has three steps in the order of the film", () => {
    const { document } = page();
    expect(steps(document).map(step => step.dataset.chapter)).toEqual(["harness", "notes", "refinement"]);
    expect(steps(document).every(step => !step.disabled)).toBe(true);
    const cues = steps(document).map(step => Number(step.dataset.at));
    expect(cues[0]).toBe(0);
    expect(cues).toEqual([...cues].sort((a, b) => a - b));
    expect(cues.at(-1)).toBeLessThan(25);
  });

  it("keeps the chapter and the step of the film on a language switch", () => {
    const { document, window, videos: [movie] } = page();
    const show = id => {
      for (const part of document.querySelectorAll("#main > [id]")) {
        const box = part.id === id ? { top: 54, bottom: 900 } : { top: -900, bottom: -100 };
        part.getBoundingClientRect = () => box;
      }
      window.dispatchEvent(new window.Event("pageshow"));
    };
    const nav = document.createElement("script");
    nav.textContent = readFileSync(path.join(ROOT, "static/js/public-nav.js"), "utf8");
    document.head.appendChild(nav);
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    const language = document.querySelector(".film-lang");
    language.addEventListener("click", event => event.preventDefault());
    show("websites");
    language.click();
    expect(language.hash).toBe("#websites");
    show("harness");
    steps(document)[1].click();
    language.click();
    expect(movie.currentTime).toBe(6.7);
    expect(language.hash).toBe("#notes");
    window.close();
  });

  it("follows the frames only while the film plays in view", () => {
    for (const phone of [false, true]) {
      const { window, document, videos: [movie], view, settle } = page({ phone });
      const callbacks = new Set();
      movie.requestVideoFrameCallback = fn => { callbacks.add(fn); return fn; };
      movie.cancelVideoFrameCallback = fn => callbacks.delete(fn);
      view(.9);
      settle();
      expect(callbacks.size).toBe(1);
      const [present] = callbacks;
      callbacks.delete(present);
      movie.currentTime = 9.2;
      present();
      expect(active(document)).toBe(1);
      expect(filled(document)).toEqual([1, .5, 0]);
      expect(callbacks.size).toBe(1);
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
    steps(document)[2].click();
    expect(movie.currentTime).toBe(11.7);
    movie.click();
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    expect(movie.getAttribute("src")).toBe("demo-dark.mp4");
    expect(movie.currentTime).toBe(11.7);
    expect(movie.paused).toBe(true);
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("demo-dark.mp4");
  });

  it("plays the upright cut on a phone and keeps the moment when it is turned", async () => {
    const { document, window, videos: [movie], view, settle, upright } = page({ phone: true });
    const posters = () => [...document.querySelectorAll(".lc-screen source")].filter(el => el.media !== "not all").map(el => el.getAttribute("srcset"));
    expect(posters()).toEqual(["demo-tall-light.webp"]);
    view(.85);
    settle();
    expect(movie.getAttribute("src")).toBe("demo-tall-light.mp4");
    steps(document)[1].click();
    upright.matches = false;
    upright.dispatchEvent(new window.Event("change"));
    expect(movie.getAttribute("src")).toBe("demo-light.mp4");
    expect(movie.currentTime).toBe(6.7);
    upright.matches = true;
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    expect(movie.getAttribute("src")).toBe("demo-tall-dark.mp4");
    expect(posters()).toEqual(["demo-tall-dark.webp", "demo-dark.webp"]);
  });

  it("marks the running step through clicks, links and the loop", () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    steps(document)[2].click();
    expect(movie.currentTime).toBe(11.7);
    expect(active(document)).toBe(2);
    expect(filled(document)).toEqual([1, 1, 0]);
    window.location.hash = "notes";
    window.dispatchEvent(new window.Event("hashchange"));
    expect(movie.currentTime).toBe(6.7);
    expect(active(document)).toBe(1);
    for (const [time, index] of [[6.6, 0], [11.6, 1], [19.5, 2], [0, 0]]) {
      movie.currentTime = time;
      movie.dispatchEvent(new window.Event("timeupdate"));
      expect(active(document)).toBe(index);
      expect(document.querySelectorAll("[aria-current=step]")).toHaveLength(1);
    }
    // The same link twice fires no hashchange and still goes back.
    document.querySelector(".to-notes").click();
    expect(movie.currentTime).toBe(6.7);
  });

  it("leaves reduced motion and data saver viewers in control", () => {
    for (const mode of [{ reduced: true }, { saveData: true }]) {
      const { document, videos: [movie], view, settle } = page(mode);
      view(.9);
      settle();
      expect(movie.hasAttribute("src")).toBe(false);
      document.querySelector(".lc-toggle").click();
      expect(movie.paused).toBe(false);
      document.querySelector(".lc-toggle").click();
      expect(movie.paused).toBe(true);
      steps(document)[2].click();
      expect(movie.paused).toBe(false);
      expect(movie.currentTime).toBe(11.7);
    }
  });

  it("waits for metadata on a deep link with data saver", () => {
    const { document, window, videos: [movie], view, settle } =
      page({ hash: "#refinement", ready: false, saveData: true });
    view(.8);
    settle();
    expect(movie.hasAttribute("src")).toBe(false);
    expect(active(document)).toBe(2);
    document.querySelector(".lc-toggle").click();
    movie.readyState = 1;
    movie.dispatchEvent(new window.Event("loadedmetadata"));
    expect(movie.currentTime).toBe(11.7);
  });

  it("keeps the steps readable and a direct link if loading fails", async () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    movie.pause();
    movie.dispatchEvent(new window.Event("error"));
    expect(document.querySelector(".lc-interactive")).toBeNull();
    expect(steps(document).every(step => step.disabled && step.textContent.trim())).toBe(true);
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("demo-light.mp4");
    document.documentElement.classList.add("dark-mode");
    await Promise.resolve();
    settle();
    expect(movie.getAttribute("src")).toBe("demo-dark.mp4");
    expect(steps(document).some(step => step.disabled)).toBe(false);
  });

  it("takes the chosen colours into the app and to the sample site", async () => {
    const { document, window } = page();
    const app = document.querySelector(".nav-cta");
    app.addEventListener("click", event => event.preventDefault());
    app.click();
    expect(window.localStorage.getItem("theme")).toBeNull();
    const button = document.querySelector(".film-theme");
    expect(button.hidden).toBe(false);
    button.click();
    await Promise.resolve();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".ride-link").hash).toBe("#dark");
    app.click();
    expect(window.localStorage.getItem("theme")).toBe("dark");
    // A choice made in the app itself stays.
    window.localStorage.setItem("theme", "light");
    app.click();
    expect(window.localStorage.getItem("theme")).toBe("light");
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
