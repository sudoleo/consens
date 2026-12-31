/**
 * The page Projects (static/js/projects-page.js): the way to begin one and a
 * tile for each project, in the order of the moment the page was opened.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 11, 29, 15, 0).getTime();   // a Tuesday
const HOUR = 3600000, DAY = 24 * HOUR;
const index = readFileSync("templates/index.html", "utf8");
const cut = (id) => index.slice(index.indexOf(`<main id="${id}"`), index.indexOf("</main>", index.indexOf(`<main id="${id}"`)) + 7);

function boot(list, { phone = false, reduced = false, heard = true, measureText } = {}) {
  const calls = { open: vi.fn(), back: vi.fn(), gone: vi.fn() };
  const state = { list, phone };
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/projects-page.js"], {
    body: `${cut("projectsPage")}${cut("projectPage")}<div class="input-section"></div>`,
    before(win) {
      if (measureText) win.HTMLCanvasElement.prototype.getContext = () => ({ measureText: word => measureText(word, win.document) });
      // Calendar labels use new Date() as well as Date.now(), even across midnight.
      win.Date = class extends win.Date {
        constructor(...args) { super(...(args.length ? args : [NOW])); }
        static now() { return NOW; }
      };
      win.requestAnimationFrame = (run) => win.setTimeout(run, 0);
      win.matchMedia = () => ({ matches: state.phone, addEventListener() {} });
      win.App = {
        chatProjects: { all: () => state.list, stateOf: (id) => state.list.find((one) => one.id === id).state || "", usedAt: (id) => state.list.find((one) => one.id === id).used || 0, heard: () => heard },
        motion: { reduced: () => reduced, ms: () => 10, ease: () => "linear", finger: () => ({ add() {}, speed: () => 0 }) },
        watch: { openProject: calls.open, openProjects: calls.back, stoodAt: () => 0 }, projectPage: { gone: calls.gone },
      };
    },
  });
  document.getElementById("projectsPage").hidden = false;
  window.App.projectsPage.anew();
  window.App.projectsPage.render();
  return { window, document, state, calls, page: window.App.projectsPage,
    changed: async () => { window.dispatchEvent(new window.CustomEvent("consensio:projects")); await new Promise((resolve) => setTimeout(resolve, 5)); } };
}
const project = (name, more = {}) => ({ id: `p_${name}`, name, used: NOW - HOUR, ...more });
const tiles = (document) => [...document.querySelectorAll("#projectsPageBody .project-tile")].map((tile) =>
  [...tile.querySelectorAll("span:not([hidden]):not([aria-hidden])")].map((part) => part.textContent.trim()).filter(Boolean).join(" | "));

describe("the page Projects", () => {
  it("has the way to a new one above the tiles, and is only that without a project", () => {
    const { document, calls } = boot([]);
    expect(tiles(document)).toEqual([]);
    document.getElementById("projectsPageNew").click();
    expect(calls.open).toHaveBeenCalledWith("", expect.anything());
  });

  it("says what a project is for where there is none, once the list is known", () => {
    const empty = document => document.getElementById("projectsPageEmpty").hidden;
    expect(empty(boot([]).document)).toBe(false);
    expect(empty(boot([], { heard: false }).document)).toBe(true);
    expect(empty(boot([project("Shop")]).document)).toBe(true);
  });

  it("updates status without forcing tile layout and rechecks word breaks after a rename", () => {
    const { window, document, page, state } = boot([]);
    const observe = vi.fn(), unobserve = vi.fn();
    window.ResizeObserver = class { observe = observe; unobserve = unobserve; };
    state.list.push(project("Shop"));
    page.render();
    expect(observe).toHaveBeenCalledOnce();
    const width = vi.fn(() => 180);
    Object.defineProperty(document.querySelector(".project-tile .project-tile-name"), "clientWidth", { get: width });
    state.list[0].state = "works";
    page.render();
    expect(observe).toHaveBeenCalledOnce();
    state.list[0].name = "Store";
    page.render();
    expect(unobserve).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledTimes(2);
    expect(width).not.toHaveBeenCalled();
  });

  it("measures shared words once and finishes measuring before attaching the first tile", () => {
    const measureText = vi.fn((word, doc) => {
      expect(doc.querySelector(".project-tile")).toBeNull();
      return { width: word.length * 18 };
    });
    const { document, page } = boot([project("Trip North"), project("Trip South-East")], { measureText });
    page.render();
    expect(measureText.mock.calls.map(([word]) => word)).toEqual(["Trip", "North", "South-", "East"]);
    expect([...document.querySelectorAll(".project-tile .project-tile-name")].map(title => title.style.getPropertyValue("--widest"))).toEqual(["5.00", "6.00"]);
  });

  it("says a name and one word on each, what needs the person first, then what is at work, then what was used last", () => {
    const { document } = boot([project("Garden", { used: NOW - 9 * DAY }), project("Lisbon"), project("Shop", { state: "works", used: NOW - 3 * DAY }), project("Taxes", { state: "needs", used: NOW - 5 * DAY }),
      project("Talk", { state: "done", used: NOW - 2 * HOUR }), project("Flat", { used: NOW - DAY }), project("Bike", { used: NOW - 3 * DAY })]);
    expect(tiles(document)).toEqual(["Taxes | Needs you", "Shop | Working", "Lisbon | Today", "Talk | Done", "Flat | Yesterday", "Bike | Saturday", "Garden | December 20"]);
    // The whole tile is the button, and its name says how the project stands. Beside it are only its options.
    expect([...document.querySelectorAll("#projectsPageBody > li")].every((item) => item.children.length === 2 && item.firstElementChild.matches("button.project-tile") && item.lastElementChild.matches("button.project-options"))).toBe(true);
    expect(document.querySelector(".project-options").getAttribute("aria-label")).toBe("Project options: Taxes");
    expect(document.querySelectorAll(".project-tile-sign:not([aria-hidden='true'])")).toHaveLength(0);
  });

  it("says that a project waits, without a sign that turns, after what works", () => {
    const { document } = boot([project("Trip", { state: "waits" }), project("Shop", { state: "works", used: NOW - DAY }), project("Flat")]);
    expect(tiles(document)).toEqual(["Shop | Working", "Trip | Waiting", "Flat | Today"]);
    expect([...document.querySelectorAll(".project-tile")].map((tile) => Boolean(tile.querySelector(".spinner")))).toEqual([true, false, false]);
  });

  it("moves nothing while it is looked at, and sorts anew when it is opened again", async () => {
    const { document, state, changed, page } = boot([project("Lisbon"), project("Shop", { used: NOW - DAY })]);
    const [, shop] = document.querySelectorAll(".project-tile");
    state.list = [project("Lisbon"), project("Shop", { used: NOW, state: "needs" }), project("Taxes")];
    await changed();
    expect(tiles(document)).toEqual(["Lisbon | Today", "Shop | Needs you", "Taxes | Today"]);
    expect(document.querySelectorAll(".project-tile")[1]).toBe(shop);
    state.list = state.list.slice(1);
    await changed();
    expect(tiles(document)).toEqual(["Shop | Needs you", "Taxes | Today"]);
    page.anew();
    page.render();
    expect(tiles(document)[0]).toBe("Shop | Needs you");
  });

  it("keeps the order open after a start until the computers have answered, or a hand is on the page", async () => {
    const start = async (touched) => {
      const one = boot([project("Lisbon"), project("Shop", { used: NOW - DAY })]);
      one.window.App.connect = { status: () => "loading" };
      one.page.anew();
      one.page.render();
      if (touched) one.document.getElementById("projectsPageBody").dispatchEvent(new one.window.Event("pointerdown"));
      one.state.list = [project("Lisbon"), project("Shop", { used: NOW - DAY, state: "needs" })];
      await one.changed();
      return tiles(one.document);
    };
    expect(await start(false)).toEqual(["Shop | Needs you", "Lisbon | Today"]);
    expect(await start(true)).toEqual(["Lisbon | Today", "Shop | Needs you"]);
  });

  it("tells two of the same name apart with a second line, and only those", () => {
    const { document } = boot([project("Shop", { hint: "~/dev", folder: {} }), project("Notes", { id: "p_1", since: NOW - 40 * DAY }), project("notes", { id: "p_2", since: NOW - 3 * DAY }),
      project("Trip", { id: "p_3", since: NOW - 3 * DAY }), project("Trip", { id: "p_4", since: NOW - 3 * DAY - HOUR }), project("Lisbon", { since: NOW })]);
    expect(tiles(document)).toEqual(["Shop | ~/dev | Today", "Notes | Since Nov 19 | Today", "notes | Since Dec 26 | Today", "Trip | Since Dec 26, 15:00 | Today", "Trip | Since Dec 26, 14:00 | Today", "Lisbon | Today"]);
  });

  it("opens a project, and gives the focus back to its tile", () => {
    const { window, document, calls } = boot([project("Lisbon"), project("Shop")]);
    const tile = document.querySelectorAll(".project-tile")[1];
    tile.click();
    expect(calls.open).toHaveBeenCalledWith("p_Shop", expect.anything());
    window.dispatchEvent(new window.CustomEvent("consensio:view-changed", { detail: { page: "projects" } }));
    expect(document.activeElement).toBe(tile);
  });

  it("leaves the change of the pages to whoever asked where nothing moves", () => {
    const swap = vi.fn();
    for (const how of [{}, { phone: true, reduced: true }]) {
      const { document, page } = boot([project("Shop")], how);
      expect(page.slide(document.getElementById("projectsPage"), document.getElementById("projectPage"), swap)).toBe(false);
    }
    expect(swap).not.toHaveBeenCalled();
  });

  it("holds both pages at their start until the new one is painted, then moves them, and lets go of both", async () => {
    const { window, document, page } = boot([project("Shop")], { phone: true });
    const frames = [];
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    window.requestAnimationFrame = (run) => frames.push(run);
    let done;
    const animate = window.Element.prototype.animate = vi.fn(() => ({ finished: new Promise((resolve) => { done ||= resolve; }), cancel() {} }));
    const list = document.getElementById("projectsPage"), one = document.getElementById("projectPage"), swap = vi.fn();
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 400 });

    expect(page.slide(list, one, swap)).toBe(true);
    expect(swap).toHaveBeenCalledOnce();
    expect(one.style.translate).toBe("400px 0");
    frames.shift()();
    expect(animate).not.toHaveBeenCalled();
    frames.shift()();
    expect(animate.mock.calls[0][0].map((frame) => frame.translate)).toEqual(["400px 0", "0px 0"]);
    done();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([one.style.translate, list.style.translate, page.moving()]).toEqual(["", "", false]);
  });
});
