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

function boot(list, { phone = false, reduced = false, heard = true, reaches = -Infinity, placed = {} } = {}) {
  const calls = { open: vi.fn(), back: vi.fn(), gone: vi.fn() };
  const state = { list, phone, reaches };
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/task-rows.js", "static/js/projects-page.js"], {
    body: `${cut("projectsPage")}${cut("projectPage")}<div class="input-section"></div>`,
    before(win) {
      // Calendar labels use new Date() as well as Date.now(), even across midnight.
      win.Date = class extends win.Date {
        constructor(...args) { super(...(args.length ? args : [NOW])); }
        static now() { return NOW; }
      };
      win.requestAnimationFrame = (run) => win.setTimeout(run, 0);
      win.matchMedia = () => ({ matches: state.phone, addEventListener() {} });
      win.bookmarksData = list.flatMap((one) => one.chats || []);
      win.App = {
        chatProjects: { all: () => state.list, standsAt: (id) => state.list.find((one) => one.id === id).state || "", usedAt: (id) => state.list.find((one) => one.id === id).used || 0, heard: () => heard,
          chatsOf: (id) => state.list.find((one) => one.id === id).chats || [], standing: (id) => state.standing?.[id] || { state: "" }, nowOf: (id, one) => one, hasChats: () => false, placed: () => placed },
        chatList: { toTime: (value) => Date.parse(value) || 0 }, bookmarkUi: { reaches: () => state.reaches },
        connect: { status: () => "ready", chat: (id) => (id.startsWith("pc_") ? { device: "mac", chat: id.slice(3) } : null) }, connectChats: { reaches: () => state.reaches },
        connectTasks: { get: (id) => state.tasks?.[id], heard: () => true, gist: (id) => state.gists?.[id] || "" },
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
  [...tile.querySelectorAll(":is(.project-tile-name, .project-tile-hint, .project-tile-word, .project-tile-line, .project-tile-more):not([hidden])")].map((part) => part.textContent.trim()).filter(Boolean).join(" | "));
const given = (title, state, hours, more = {}) => ({ id: `pc_${title}`, title, timestamp: new Date(NOW - hours * HOUR).toISOString(), ...(state ? { task: { by: "lead", state } } : {}), ...more });
const lead = (title = "Project chat") => given(title, "", 50, { coordinates: true, began: new Date(NOW - 60 * HOUR).toISOString() });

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

  it("names up to three tasks, what needs the person first, then what is at work, then what was done last", () => {
    const chats = [lead(), given("Old", "done", 9), given("New", "done", 2), given("Queue", "queued", 4), given("Asks", "running", 6), given("Work", "running", 1), given("Stopped", "stopped", 8)];
    const one = boot([project("Shop", { state: "needs", since: NOW - 60 * HOUR, chats }), project("Flat", { state: "done", since: NOW - 60 * HOUR, chats: [lead(), given("Bath", "done", 3), given("Roof", "stopped", 4)] })]);
    one.state.tasks = { pc_Asks: { state: "asking", since: NOW - 6 * HOUR }, pc_Work: { state: "running", since: NOW - HOUR } };
    one.page.anew(); one.page.render();
    expect(tiles(one.document)).toEqual(["Shop | Asks, Needs you. | Work, Working. | Queue, Waiting. | + 3 more", "Flat | Bath, Done. | Roof."]);
    // One sign turns at most, and the tile stays one button with one name.
    expect(one.document.querySelectorAll(".spinner")).toHaveLength(0);
    const tile = one.document.querySelector(".project-tile");
    expect(tile.getAttribute("aria-label")).toBe("Shop, Needs you");
    expect(one.document.getElementById(tile.getAttribute("aria-describedby")).textContent).toContain("Asks, Needs you. Work, Working.");
    expect(tile.querySelectorAll("button, a, [tabindex]")).toHaveLength(0);
  });

  it("says of a project that is done that changes wait, with one click to the newest of them", async () => {
    const waits = (title, hours) => given(title, "done", hours, { task: { by: "lead", state: "done", left: true } });
    const chats = [lead(), given("New", "done", 1), waits("Cart", 3), waits("Roof", 2)];
    const one = boot([project("Flat", { state: "works", since: NOW - 60 * HOUR, chats: [lead(), given("Work", "running", 1)] }), project("Shop", { state: "left", since: NOW - 60 * HOUR, chats })]);
    one.state.tasks = { pc_Work: { state: "running", since: NOW - HOUR } };
    one.window.App.connectPanel = { openChanges: vi.fn() };
    one.page.anew(); one.page.render();
    expect(tiles(one.document)).toEqual(["Shop | Roof, Changes waiting. | Cart, Changes waiting. | New, Done.", "Flat | Work, Working."]);
    const [item] = one.document.querySelectorAll("#projectsPageBody > li"), button = item.querySelector(":scope > .task-changes");
    expect([item.dataset.state, item.firstElementChild.getAttribute("aria-label"), button.getAttribute("aria-label")]).toEqual(["left", "Shop, Changes waiting", "Changes waiting: Roof"]);
    button.click();
    expect(one.window.App.connectPanel.openChanges).toHaveBeenCalledWith("pc_Roof");
    expect(one.calls.open).not.toHaveBeenCalled();
    for (const chat of chats) delete chat.task?.left;
    one.state.list[1].state = "done";
    await one.changed();
    expect([item.dataset.state, item.querySelector(".task-changes")]).toEqual(["done", null]);
  });

  it("says a number only where every chat of the project is known", () => {
    const chats = [lead(), ...[1, 2, 3, 4, 5].map((hours) => given(`T${hours}`, "done", hours))];
    const last = (how, more = {}) => tiles(boot([project("Shop", { since: NOW - 60 * HOUR, chats, ...more })], how).document)[0].split(" | ").at(-1);
    expect(last({})).toBe("+ 2 more");
    expect(last({ reaches: NOW - 70 * HOUR })).toBe("+ 2 more");
    expect(last({ reaches: NOW - 50 * HOUR })).toBe("+ more");
    expect(last({ heard: false })).toBe("+ more");
    expect(last({ placed: { elsewhere: "p_Shop" } })).toBe("+ more");
    expect(last({ placed: { elsewhere: "p_Other" } })).toBe("+ 2 more");
    // A folder's are as old as its project chat.
    expect(last({ reaches: NOW - 70 * HOUR }, { folder: { device: "mac" }, since: 0 })).toBe("+ 2 more");
    expect(last({ reaches: NOW - 50 * HOUR }, { folder: { device: "mac" }, since: 0 })).toBe("+ more");
  });

  it("says in one line how a project stands that gave nothing away", () => {
    const only = (state, more = {}) => project(state || "rest", { state, chats: [given("First words", "", 1)], ...more });
    const one = boot([only("works"), only("done"), only("needs"), only("waits"), only("")]);
    one.state.tasks = { "pc_First words": { state: "", since: NOW - 20 * 60000, asks: "Which colour?" } };
    one.state.gists = { "pc_First words": "All receipts are sorted." };
    one.page.anew(); one.page.render();
    expect(tiles(one.document)).toEqual(["needs | Which colour?", "works | Working for 20m", "waits | Waiting", "done | All receipts are sorted.", "rest | Last used today"]);
  });

  it("names the project chat among its tasks only while it needs somebody", () => {
    const one = boot([project("Shop", { chats: [lead("Plan"), given("Cart", "done", 1)] })]);
    expect(tiles(one.document)).toEqual(["Shop | Cart, Done."]);
    one.state.standing = { pc_Plan: { state: "failed" } };
    one.page.render();
    expect(tiles(one.document)).toEqual(["Shop | Plan, Needs you. | Cart, Done."]);
  });

  it("keeps the room for the chats a computer is about to name, and says nothing until then", () => {
    const placed = { a: "p_Shop", b: "p_Shop", c: "p_Shop", d: "p_Other" };
    const one = boot([project("Shop"), project("Other", { used: NOW - DAY, chats: [given("d", "", 30)] })], { placed });
    const room = () => [...one.document.querySelectorAll(".project-tile-tasks")].map((at) => at.style.getPropertyValue("--lines"));
    expect([tiles(one.document), room()]).toEqual([["Shop", "Other | Last used yesterday"], ["2", "1"]]);
    one.state.list[0].chats = [lead("a"), given("b", "done", 1), given("c", "done", 2)];
    one.page.render();
    expect([tiles(one.document)[0], room()]).toEqual(["Shop | b, Done. | c, Done.", ["2", "1"]]);
  });

  it("never makes a tile lower while it is looked at, and draws nothing twice", () => {
    const one = boot([project("Shop", { chats: [lead(), given("A", "done", 1), given("B", "done", 2)] })]);
    const tasks = one.document.querySelector(".project-tile-tasks"), first = tasks.firstChild;
    one.page.render();
    expect(tasks.firstChild).toBe(first);
    expect(tasks.style.getPropertyValue("--lines")).toBe("2");
    one.state.list = [project("Shop", { chats: [lead(), given("A", "done", 1)] })];
    one.page.render();
    expect([tasks.children.length, tasks.style.getPropertyValue("--lines")]).toEqual([1, "2"]);
    one.page.anew(); one.page.render();
    expect(tasks.style.getPropertyValue("--lines")).toBe("1");
  });

  it("says a name and how it stands on each, what needs the person first, then what is at work, then what was used last", () => {
    const { document } = boot([project("Garden", { used: NOW - 9 * DAY }), project("Lisbon"), project("Shop", { state: "works", used: NOW - 3 * DAY }), project("Taxes", { state: "needs", used: NOW - 5 * DAY }),
      project("Talk", { state: "done", used: NOW - 2 * HOUR }), project("Flat", { used: NOW - DAY }), project("Bike", { used: NOW - 3 * DAY })]);
    expect(tiles(document)).toEqual(["Taxes | Needs you", "Shop | Working", "Lisbon | Last used today", "Talk | Done", "Flat | Last used yesterday", "Bike | Last used on Saturday", "Garden | Last used on December 20"]);
    // The whole tile is the button, and its name says how the project stands. Beside it are only its options.
    expect([...document.querySelectorAll("#projectsPageBody > li")].every((item) => item.children.length === 2 && item.firstElementChild.matches("button.project-tile") && item.lastElementChild.matches("button.project-options"))).toBe(true);
    expect(document.querySelector(".project-options").getAttribute("aria-label")).toBe("Project options: Taxes");
    expect(document.querySelectorAll(".project-tile-sign:not([aria-hidden='true'])")).toHaveLength(0);
  });

  it("says that a project waits, without a sign that turns, after what works", () => {
    const { document } = boot([project("Trip", { state: "waits" }), project("Shop", { state: "works", used: NOW - DAY }), project("Flat")]);
    expect(tiles(document)).toEqual(["Shop | Working", "Trip | Waiting", "Flat | Last used today"]);
    expect([...document.querySelectorAll(".project-tile")].map((tile) => Boolean(tile.querySelector(".spinner")))).toEqual([true, false, false]);
  });

  it("moves nothing while it is looked at, and sorts anew when it is opened again", async () => {
    const { document, state, changed, page } = boot([project("Lisbon"), project("Shop", { used: NOW - DAY })]);
    const [, shop] = document.querySelectorAll(".project-tile");
    state.list = [project("Lisbon"), project("Shop", { used: NOW, state: "needs" }), project("Taxes")];
    await changed();
    expect(tiles(document)).toEqual(["Lisbon | Last used today", "Shop | Needs you", "Taxes | Last used today"]);
    expect(document.querySelectorAll(".project-tile")[1]).toBe(shop);
    state.list = state.list.slice(1);
    await changed();
    expect(tiles(document)).toEqual(["Shop | Needs you", "Taxes | Last used today"]);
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
    expect(await start(false)).toEqual(["Shop | Needs you", "Lisbon | Last used today"]);
    expect(await start(true)).toEqual(["Lisbon | Last used today", "Shop | Needs you"]);
  });

  it("tells two of the same name apart with a second line, and only those", () => {
    const { document } = boot([project("Shop", { hint: "~/dev", folder: {} }), project("Notes", { id: "p_1", since: NOW - 40 * DAY }), project("notes", { id: "p_2", since: NOW - 3 * DAY }),
      project("Trip", { id: "p_3", since: NOW - 3 * DAY }), project("Trip", { id: "p_4", since: NOW - 3 * DAY - HOUR }), project("Lisbon", { since: NOW })]);
    expect(tiles(document)).toEqual(["Shop | ~/dev | Last used today", "Notes | Since Nov 19 | Last used today", "notes | Since Dec 26 | Last used today", "Trip | Since Dec 26, 15:00 | Last used today", "Trip | Since Dec 26, 14:00 | Last used today", "Lisbon | Last used today"]);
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
