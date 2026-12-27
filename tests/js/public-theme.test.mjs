import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/public-theme.js"), "utf8");

function page({ blocked = false, preference, landing = false, preview } = {}) {
  const { window } = new JSDOM("<!doctype html><html></html>", {
    url: "https://consens.io/", runScripts: "outside-only",
  });
  const system = Object.assign(new window.EventTarget(), { matches: true });
  window.matchMedia = () => system;
  if (preference) window.localStorage.setItem("theme", preference);
  if (blocked) {
    Object.defineProperty(window, "localStorage", {
      get() { throw new window.DOMException("Blocked", "SecurityError"); },
    });
  }
  if (landing) window.document.documentElement.setAttribute("data-landing", "");
  if (preview) window.sessionStorage.setItem("landing-theme", preview);
  window.eval(SCRIPT);
  const dark = () => window.document.documentElement.classList.contains("dark-mode");
  return { window, dark, system };
}

describe("public page theme", () => {
  it("applies the tab's preview before first paint and after Back on the landing page alone", () => {
    const { window, dark } = page({ landing: true, preference: "light", preview: "dark" });
    expect(dark()).toBe(true);
    window.sessionStorage.setItem("landing-theme", "light");
    window.localStorage.setItem("theme", "dark");
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
    expect(dark()).toBe(false);
    expect(page({ preference: "light", preview: "dark" }).dark()).toBe(false);
  });

  it("follows the system even if storage is unavailable", () => {
    const { window, dark, system } = page({ blocked: true });
    expect(dark()).toBe(true);
    system.matches = false;
    system.dispatchEvent(new window.Event("change"));
    expect(dark()).toBe(false);
  });

  it("honours the app preference, including changes in another tab and history restores", () => {
    const { window, dark } = page({ preference: "light" });
    expect(dark()).toBe(false);
    window.localStorage.setItem("theme", "dark");
    window.dispatchEvent(new window.StorageEvent("storage", { key: "theme" }));
    expect(dark()).toBe(true);
    window.localStorage.setItem("theme", "light");
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
    expect(dark()).toBe(false);
    window.localStorage.clear();
    window.dispatchEvent(new window.StorageEvent("storage", { key: null }));
    expect(dark()).toBe(true);
  });
});
