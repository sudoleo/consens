import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers/appWindow.mjs";

const SCRIPT = readFileSync(path.join(ROOT, "static/js/connect-guide.js"), "utf8");

const CASES = `
  <fieldset class="guide-system">
    <input type="radio" name="system" value="mac" checked>
    <input type="radio" name="system" value="windows">
  </fieldset>
  <section id="help">
    <details><summary>Offline</summary><p id="device_offline">…</p></details>
    <details><summary>Busy</summary><p id="provider_busy"><span id="provider_error"></span>…</p></details>
    <details><summary>More</summary><div><details><summary>Full</summary><p id="disk_full">…</p></details></div></details>
  </section>`;

function guide({ hash = "", platform = "MacIntel", agent = "", macAlone = false } = {}) {
  const cases = macAlone ? CASES.replace('value="windows"', 'value="windows" data-linux') : CASES;
  const { window } = new JSDOM(`<!doctype html><body>${cases}</body>`, {
    url: `https://consens.io/help/connect${hash}`, runScripts: "outside-only", pretendToBeVisual: true,
  });
  const { document } = window;
  Object.defineProperty(window.navigator, "platform", { value: platform });
  Object.defineProperty(window.navigator, "userAgent", { value: agent });
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.eval(SCRIPT);
  const open = () => [...document.querySelectorAll("details[open] summary")].map(line => line.textContent);
  const loaded = () => new Promise(done => window.addEventListener("load", () => setTimeout(done, 80)));
  return { window, document, scrolled, open, loaded };
}

describe("guide to the own plan", () => {
  it("opens only the case in the address and has the last word on where the page stands", async () => {
    const { document, scrolled, open, loaded } = guide({ hash: "#device_offline" });
    let atLoad;
    document.defaultView.addEventListener("load", () => { atLoad = scrolled.length; });
    await loaded();
    expect(open()).toEqual(["Offline"]);
    expect(scrolled.length).toBeGreaterThan(atLoad);
    expect(scrolled.at(-1)).toBe(document.querySelector("details"));
  });

  it("reveals the focused step in either direction only when the row scrolls", async () => {
    const { document, loaded, scrolled } = guide();
    const row = document.createElement("ol");
    row.className = "guide-steps";
    row.innerHTML = '<li><a href="#one">One</a></li><li><a href="#two">Two</a></li>';
    document.body.append(row);
    Object.defineProperties(row, { scrollWidth: { value: 682 }, clientWidth: { value: 305, configurable: true } });
    await loaded();
    const [first, second] = row.children;
    first.firstChild.focus();
    second.firstChild.focus();
    first.firstChild.focus();
    expect(scrolled).toEqual([first, second, first]);
    Object.defineProperty(row, "clientWidth", { value: 682 });
    second.firstChild.focus();
    expect(scrolled).toHaveLength(3);
  });

  it("finds a second code of the same case, also when the address changes later", async () => {
    const { window, open, loaded } = guide();
    await loaded();
    expect(open()).toEqual([]);
    window.location.hash = "#provider_error";
    await new Promise(done => setTimeout(done, 20));
    expect(open()).toEqual(["Busy"]);
  });

  it("opens a rare case with the line that holds it, and goes to the case", async () => {
    const { document, scrolled, open, loaded } = guide({ hash: "#disk_full" });
    await loaded();
    expect(open()).toEqual(["More", "Full"]);
    expect(scrolled.at(-1)).toBe(document.getElementById("disk_full").parentElement);
  });

  it("leaves everything closed for a section or an unknown address", async () => {
    for (const hash of ["#help", "#nothing", "#%22"]) {
      const { scrolled, open, loaded } = guide({ hash });
      await loaded();
      expect(open()).toEqual([]);
      expect(scrolled).toEqual([]);
    }
  });

  it("sends the address the page names: before the guide is public, that is the app", async () => {
    for (const link of ["/help/connect", "/app#connect"]) {
      const { window } = new JSDOM(`<!doctype html><body><p class="guide-send" hidden data-copied="Copied" data-link="${link}"><button></button></p></body>`,
        { url: "https://consens.io/help/connect", runScripts: "outside-only" });
      const sent = [];
      window.navigator.share = async ({ url }) => { sent.push(url); };
      window.eval(SCRIPT);
      window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
      expect(window.document.querySelector(".guide-send").hidden).toBe(false);
      window.document.querySelector("button").click();
      expect(new Set(sent)).toEqual(new Set([`https://consens.io${link}`]));
    }
  });

  it("starts with the steps for the reader's computer", () => {
    const chosen = platform => guide({ platform }).document.querySelector("input:checked").value;
    expect(chosen("Win32")).toBe("windows");
    expect(chosen("MacIntel")).toBe("mac");
    expect(chosen("iPhone")).toBe("mac");
  });

  it("leads Linux to the line only where the Mac has an app", () => {
    const chosen = options => guide({ platform: "Linux x86_64", ...options }).document.querySelector("input:checked").value;
    expect(chosen()).toBe("mac");
    expect(chosen({ macAlone: true })).toBe("windows");
    expect(chosen({ macAlone: true, agent: "Mozilla/5.0 (Android 15; Mobile)" })).toBe("mac");
    expect(chosen({ macAlone: true, platform: "MacIntel" })).toBe("mac");
  });
});
