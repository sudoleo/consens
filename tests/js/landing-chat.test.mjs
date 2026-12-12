import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/landing-chat.js"), "utf8");

const PAGE = `
<a id="navCtaButton" href="/app">Open app</a>
<main>
  <div class="lc-films">
    ${["trip", "watch"].map(name => `
      <figure class="lc-film" data-film="${name}">
        <div class="lc-device">
          <picture><source media="(max-width: 720px) and (orientation: portrait)"></picture>
          <video data-desktop="${name}.mp4" data-phone="${name}-phone.mp4"></video>
          <div class="lc-status"><span>9:41</span></div>
        </div>
        <button class="lc-toggle"></button><input type="range" disabled>
        <span class="lc-clock"></span><button class="lc-expand"></button><a class="lc-fallback"></a>
      </figure>`).join("")}
  </div>
  <div class="lc-dock"><a id="landingField" href="/app?focus=1"><span class="lp-composer-text">Field</span><span class="lp-send"></span></a></div>
  <span class="lc-dock-rest"></span>
</main>`;

// jsdom supplies neither video playback nor intersection events.
function page({ reduced = false, phone = false, saveData = false } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${PAGE}</body></html>`, {
    url: "https://consens.io/", runScripts: "dangerously", pretendToBeVisual: true,
  });
  const { window } = dom;
  const observers = [];
  const timers = new Set();
  const frames = [];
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
  window.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
  window.setTimeout = fn => { timers.add(fn); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  const mobile = Object.assign(new window.EventTarget(), { matches: phone });
  const motion = Object.assign(new window.EventTarget(), { matches: reduced });
  window.matchMedia = query => query.includes("reduce") ? motion : mobile;
  window.navigator.connection = { saveData };
  const videos = [...window.document.querySelectorAll("video")];
  for (const video of videos) {
    Object.defineProperty(video, "paused", { value: true, writable: true });
    Object.defineProperty(video, "duration", { value: 27 });
    video.play = async () => { video.paused = false; video.dispatchEvent(new window.Event("playing")); };
    video.pause = () => { video.paused = true; video.dispatchEvent(new window.Event("pause")); };
    video.load = () => { video.currentTime = 0; };
  }
  const script = window.document.createElement("script");
  script.textContent = SCRIPT;
  window.document.head.appendChild(script);
  const runFrame = () => frames.shift()();
  const settle = () => { for (const fn of timers) fn(); timers.clear(); };
  const view = (...ratios) => observers[2].callback(ratios.map((ratio, i) => ({
    target: videos[i].closest(".lc-device"), isIntersecting: ratio > 0, intersectionRatio: ratio,
  })));
  return { window, document: window.document, docking: observers[0], runFrame, videos, view, settle, mobile };
}

const rests = (isIntersecting, top = 900) => ({ isIntersecting, boundingClientRect: { top } });

describe("landing films and composer", () => {
  it("skips films passed on a jump and pauses playback outside the viewport", () => {
    const { videos: [trip, watch], view, settle } = page();
    view(.8, 0);
    view(0, .9);
    settle();
    expect(trip.hasAttribute("src")).toBe(false);
    expect(watch.getAttribute("src")).toBe("watch.mp4");
    expect(watch.paused).toBe(false);
    expect(watch.muted).toBe(true);
    view(.84, .1);
    settle();
    expect(watch.paused).toBe(true);
    expect(trip.paused).toBe(false);
    trip.click();
    view(0, 0);
    view(.9, 0);
    settle();
    expect(trip.paused).toBe(true);
  });

  it("switches video and fallback together on rotation", () => {
    const { document, window, mobile, videos: [trip], view, settle } = page({ phone: true });
    view(.85);
    settle();
    expect(trip.getAttribute("src")).toBe("trip-phone.mp4");
    mobile.matches = false;
    mobile.dispatchEvent(new window.Event("change"));
    settle();
    expect(trip.getAttribute("src")).toBe("trip.mp4");
    expect(document.querySelector(".lc-fallback").getAttribute("href")).toBe("trip.mp4");
  });

  it("leaves reduced motion and data saver viewers in control of playback and seeking", () => {
    for (const mode of [{ reduced: true }, { saveData: true }]) {
      const { window, document, videos: [, watch], view, settle } = page(mode);
      view(0, .9);
      settle();
      expect(watch.hasAttribute("src")).toBe(false);
      const figure = document.querySelector('[data-film="watch"]');
      figure.querySelector(".lc-toggle").click();
      expect(watch.paused).toBe(false);
      watch.dispatchEvent(new window.Event("loadedmetadata"));
      const slider = figure.querySelector("input");
      expect(slider.disabled).toBe(false);
      slider.value = "22";
      slider.dispatchEvent(new window.Event("input"));
      expect(watch.currentTime).toBe(22);
      expect(figure.querySelector(".lc-clock").textContent).toBe("0:05");
      expect(figure.querySelector(".lc-status span").textContent).toBe("15:41");
    }
  });

  it("keeps the docked field one row high until the dock rests under the last line", () => {
    const { document, docking } = page();
    const dock = document.querySelector(".lc-dock");
    expect(dock.classList.contains("is-end")).toBe(false);
    docking.callback([rests(false)]);
    expect(dock.classList.contains("is-end")).toBe(false);
    docking.callback([rests(true)]);
    expect(dock.classList.contains("is-end")).toBe(true);
    // On into the footer: the mark has left the window at its top, the dock still rests.
    docking.callback([rests(false, -300)]);
    expect(dock.classList.contains("is-end")).toBe(true);
    docking.callback([rests(false)]);
    expect(dock.classList.contains("is-end")).toBe(false);
  });

  it("lets the parts of the field glide from their place in one form to their place in the other", () => {
    const { document, docking, runFrame } = page();
    const dock = document.querySelector(".lc-dock");
    const field = document.getElementById("landingField");
    const send = field.querySelector(".lp-send");
    // Send stands lower and further right in the two rows than in the one.
    send.getBoundingClientRect = () => (dock.classList.contains("is-end")
      ? { left: 660, top: 60, width: 36, height: 36 } : { left: 650, top: 9, width: 36, height: 36 });
    field.getBoundingClientRect = () => (dock.classList.contains("is-end")
      ? { left: 0, top: 753, width: 720, height: 101 } : { left: 0, top: 800, width: 720, height: 54 });
    // Where the visit starts there is no change to watch.
    docking.callback([rests(false)]);
    expect(field.classList.contains("is-placing")).toBe(false);

    docking.callback([rests(true)]);
    expect(dock.classList.contains("is-end")).toBe(true);
    expect(field.classList.contains("is-placing")).toBe(true);
    expect(send.style.translate).toBe("-10.0px -51.0px");
    expect(field.style.getPropertyValue("--lc-from")).toBe("47.0px");
    runFrame();
    expect(field.classList.contains("is-placing")).toBe(false);
    expect(send.style.translate).toBe("");
    expect(field.style.getPropertyValue("--lc-from")).toBe("");
  });

  it("tells the app that the visitor asked for it", () => {
    for (const reduced of [false, true]) {
      const { window, document } = page({ reduced });
      const field = document.getElementById("landingField");
      field.addEventListener("click", event => event.preventDefault());
      field.click();
      expect(window.sessionStorage.getItem("skipLandingRedirect")).toBe("1");
    }
  });
});
