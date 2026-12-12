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
    <span id="watch" data-desktop="33.5" data-phone="31.5"></span>
    <div class="lc-chapters">
      <button data-desktop="0" data-phone="0" aria-pressed="true">Review</button>
      <button data-desktop="46" data-phone="44" aria-pressed="false">Sources</button>
      <button data-desktop="65" data-phone="59" aria-pressed="false">Workspace</button>
    </div>
    ${["review", "sources", "workspace"].map(name => `
      <div class="lc-caption"><h2 id="${name}-title"></h2><p id="${name}-summary"></p></div>`).join("")}
    <figure class="lc-film">
      <div class="lc-device">
        <picture><source media="(max-width: 720px) and (orientation: portrait)"></picture>
        <video loop data-desktop="demo.mp4" data-phone="demo-phone.mp4"></video>
      </div>
      <div class="lc-explainer">
        <p data-desktop="26.2" data-phone="22.8" data-end-desktop="30.3" data-end-phone="27.6" aria-hidden="true">Notes</p>
        <p data-desktop="56.8" data-phone="48.7" data-end-desktop="63.5" data-end-phone="54.5" aria-hidden="true">Sources</p>
      </div>
      <button class="lc-toggle"></button><input type="range" disabled>
      <span class="lc-clock"></span><button class="lc-expand"></button><a class="lc-fallback"></a>
    </figure>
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
    Object.defineProperty(video, "duration", { value: 85 });
    Object.defineProperty(video, "readyState", { value: 1 });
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

describe("landing movie and composer", () => {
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

  it("preserves the chapter on rotation and switches the fallback too", () => {
    const { document, window, mobile, videos: [movie], view, settle } = page({ phone: true });
    view(.85);
    settle();
    expect(movie.getAttribute("src")).toBe("demo-phone.mp4");
    document.querySelectorAll(".lc-chapters button")[2].click();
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
    expect(tick(24)).toEqual(phone ? ["Notes"] : []);
    expect(tick(29)).toEqual(phone ? [] : ["Notes"]);
    expect(tick(31)).toEqual([]);
    expect(tick(phone ? 50 : 59)).toEqual(["Sources"]);
    expect(tick(phone ? 55 : 64)).toEqual([]);
    expect(tick(0)).toEqual([]);
    const slider = document.querySelector(".lc-film input");
    slider.value = phone ? 24 : 29;
    slider.dispatchEvent(new window.Event("input"));
    expect(active()).toEqual(["Notes"]);
    mobile.matches = !phone;
    mobile.dispatchEvent(new window.Event("change"));
    expect(active()).toEqual([]);
  });

  it("keeps the active caption in sync through seeks, Watch links and the loop", () => {
    const { document, window, videos: [movie], view, settle } = page();
    view(.9);
    settle();
    const tabs = document.querySelectorAll(".lc-chapters button");
    tabs[1].click();
    expect(movie.currentTime).toBe(46);
    expect(movie.getAttribute("aria-labelledby")).toBe("sources-title");
    window.location.hash = "watch";
    window.dispatchEvent(new window.Event("hashchange"));
    expect(movie.currentTime).toBe(33.5);
    expect(document.getElementById("watch").hasAttribute("data-current")).toBe(true);
    expect(tabs[0].getAttribute("aria-pressed")).toBe("true");
    for (const [time, index] of [[84, 2], [84.3, 0], [84.95, 0], [0, 0]]) {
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
