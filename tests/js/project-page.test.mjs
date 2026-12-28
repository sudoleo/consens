/**
 * The page of one project (static/js/project-page.js) and the project chat
 * that hands out its tasks (chat-projects.js "The project chat",
 * docs/connect.md "Koordinierender Chat").
 */
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 11, 28, 15, 0).getTime();
const MAC = "d".repeat(16), FOLDER = `${MAC}/${"f".repeat(12)}`, OWN = "p_aaaaaaaaaaaa";
const HEX = (number) => number.toString(16).padStart(32, "0");
const chat = (number) => `pc_${MAC}_${HEX(number)}`;
const at = (hours) => new Date(NOW - hours * 3600000).toISOString();
const index = readFileSync("templates/index.html", "utf8");
const PAGE = index.slice(index.indexOf('<main id="projectPage"'), index.indexOf("</main>", index.indexOf('<main id="projectPage"')) + 7);

function boot({ chats = [], tasks = [], project = FOLDER, device = {}, next = null, projects = [] } = {}) {
  const state = { tasks, next, devices: [{ id: MAC, name: "Mac", online: true, coordinates: true, ...device }], heard: null, changed: null };
  const calls = { open: vi.fn(), stop: vi.fn(), request: vi.fn(async () => ({})), start: vi.fn(), pick: vi.fn(), access: vi.fn() };
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/popover.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/chat-about.js",
    "static/js/task-rows.js", "static/js/project-page.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden></button><input id="chatSearch"><span id="heroProjectName"></span><textarea id="questionInput"></textarea>
      <div id="bookmarksContainer">${chats.map((meta) => `<div class="bookmark" data-id="${meta.id}"><p></p><button class="bookmark-menu-button"></button></div>`).join("")}<button id="bookmarksLoadMore"></button></div>${PAGE}`,
    before(win) {
      win.bookmarksData = chats;
      win.Date.now = () => NOW;
      win.location.hash = `#${encodeURIComponent(project)}`;
      win.openBookmark = calls.open;
      win.__consensioAuthState = { known: true, uid: "u1" };
      const parts = (id) => { const [, computer, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device: computer, chat: own } : null; };
      const folderOf = (id) => (parts(id) ? { key: FOLDER, id: FOLDER.slice(17), name: "shop", device: MAC, place: "~/dev/shop" } : null);
      win.App = {
        connect: { PROVIDERS: { claude: { name: "Claude", family: "Anthropic" } }, chat: parts, author: () => "claude", isTemporary: () => false, status: () => "ready", allowed: () => ["claude"],
          devices: () => state.devices, deviceName: () => "Mac", request: calls.request, subscribe(listener) { state.heard = listener; } },
        connectTasks: { all: () => state.tasks, get: (id) => state.tasks.find((task) => task.id === id) || null, gist: (id) => `Gist ${id.slice(-1)}`, connected: () => true, line: (task) => `${task.state} words`, age: () => "2 min", sentAt: () => 0,
          canResume: (task) => task.state === "failed", freeAt: () => 0, stop: calls.stop, resume: vi.fn(), subscribe(listener) { state.changed = listener; } },
        connectFolders: { ofRow: (row) => folderOf(row.dataset.id), decorate() {}, start: calls.start, pick: calls.pick,
          projects: (rows) => (rows.length ? [{ id: FOLDER, name: "shop", hint: "", folder: folderOf(rows[0].dataset.id), rows }] : []) },
        connectAccess: { next: () => state.next, open: calls.access, along() {} },
        createModelMark: () => win.document.createElement("i"), inbox: { on: () => false, when: () => "Mon" },
      };
    },
  });
  window.App.chatProjects.adopt(projects);
  document.getElementById("projectPage").hidden = false;
  window.App.chatList.sync();
  const draw = () => window.App.projectPage.render();
  draw();
  return { window, document, state, calls, draw, projects: window.App.chatProjects };
}

const row = (number, hours, more = {}) => ({ id: chat(number), title: `Chat ${number}`, timestamp: at(hours), ...more });
const task = (number, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, state, plan: "claude", since: NOW - 60000, ended: ["done", "failed"].includes(state) ? NOW - number * 1000 : 0, device: MAC, ...more });
const shown = (document) => Object.fromEntries([...document.querySelectorAll("#projectPage .tasks-section:not([hidden])")].map((section) => [section.dataset.group, [...section.querySelectorAll(".tasks-name")].map((name) => name.textContent)]));

describe("the page of a project", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("has its chats by what they need, whoever waits for the person first", () => {
    const { document } = boot({ chats: [1, 2, 3, 4, 5, 6].map((number) => row(number, number === 6 ? 80 : 1)),
      tasks: [task(1, "running"), task(2, "queued"), task(3, "asking"), task(4, "done")] });
    expect(shown(document)).toEqual({ you: ["Chat 3"], running: ["Chat 1"], queued: ["Chat 2"], done: ["Chat 4", "Chat 5"], rest: ["Chat 6"] });
    expect([...document.querySelectorAll("#projectPageBody .tasks-section")].map((section) => section.dataset.group)).toEqual(["you", "running", "queued", "done", "rest"]);
    expect(document.getElementById("projectPageTitle").textContent).toBe("shop");
    expect(document.getElementById("projectPagePlace").textContent).toBe("Mac · ~/dev/shop");
    // The instructions of a folder are the computer's.
    expect(document.getElementById("projectPageGuide").hidden).toBe(true);
  });

  it("shows the newest of the quiet ones and all of them on a click", () => {
    const { document } = boot({ chats: Array.from({ length: 12 }, (_, number) => row(number + 1, 48 + number)) });
    expect(shown(document).rest).toHaveLength(8);
    document.querySelector('[data-group="rest"] .tasks-go-all').click();
    expect(shown(document).rest).toHaveLength(12);
    expect(document.querySelector('[data-group="rest"] .tasks-go-all').hidden).toBe(true);
  });

  it("moves a chat along as its answer goes on", async () => {
    const { document, state } = boot({ chats: [row(1, 1)], tasks: [task(1, "running")] });
    state.tasks = [task(1, "done")];
    state.changed({});
    await vi.waitFor(() => expect(shown(document)).toEqual({ done: ["Chat 1"] }));
  });

  it("keeps the project chat above the others and leads to it", async () => {
    const { document, calls } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 1)], tasks: [task(1, "running"), task(2, "running")] });
    expect(shown(document)).toEqual({ lead: ["Project chat"], running: ["Chat 2"] });
    expect(document.getElementById("projectPageHint").hidden).toBe(true);
    document.getElementById("projectPageAsk").click();
    await vi.waitFor(() => expect(document.activeElement.id).toBe("questionInput"));
    expect(calls.open).toHaveBeenCalledWith(chat(1));
  });

  it("stops the whole project where the computer knows how, and what runs on this page with it", () => {
    const { document, calls } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 2), row(3, 50)], tasks: [task(1, "done"), task(2, "running", { run: "r1" })] });
    document.querySelector('[data-group="running"] .tasks-go-all').click();
    // Also those that are quiet: a message to one can be on its way.
    expect(calls.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/chats/stop`, { chats: [1, 2, 3].map(HEX) }]]);
    expect(calls.stop.mock.calls).toEqual([[chat(2)]]);
  });

  it("stops them one by one at an older program", () => {
    const { document, calls } = boot({ device: { coordinates: false }, chats: [row(1, 1), row(2, 2)], tasks: [task(1, "queued"), task(2, "asking")] });
    document.querySelector('[data-group="queued"] .tasks-go-all').click();
    expect(calls.request).not.toHaveBeenCalled();
    expect(calls.stop.mock.calls.map(([id]) => id)).toEqual([chat(1), chat(2)]);
  });

  it("offers a project chat only where a computer that knows of them is there", () => {
    for (const device of [{ coordinates: false }, { online: false }]) {
      const { document } = boot({ device, chats: [row(1, 1)] });
      expect([document.getElementById("projectPageAsk").hidden, document.getElementById("projectPageHint").hidden]).toEqual([true, true]);
    }
    const { document } = boot({ chats: [row(1, 1)] });
    expect(document.getElementById("projectPageAskWords").textContent).toBe("What should get done in shop?");
  });

  it("says so when the project is gone, and nothing before that is known", () => {
    const { window, document, draw } = boot({ project: `${MAC}/${"0".repeat(12)}`, chats: [row(1, 1)] });
    expect(document.getElementById("projectPageEmpty").textContent).toBe("This project isn’t here anymore.");
    window.App.connect.status = () => "loading";
    draw();
    expect(document.getElementById("projectPageEmpty").hidden).toBe(true);
    expect(document.getElementById("projectPageInner").hidden).toBe(true);
  });

  it("does not call a project gone whose computer is away", () => {
    const { document } = boot({ project: `${MAC}/${"0".repeat(12)}`, device: { online: false } });
    expect(document.getElementById("projectPageEmpty").textContent).toBe("This project appears once Mac is reachable.");
  });

  it("keeps no row of an account that signed out", () => {
    const { window, document, draw } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 1)], tasks: [task(2, "running")] });
    expect(document.querySelectorAll("#projectPage .tasks-row")).toHaveLength(2);
    window.__consensioAuthState = { known: true, uid: "" };
    window.bookmarksData = [];
    document.querySelectorAll("#bookmarksContainer .bookmark").forEach((node) => node.remove());
    window.App.chatProjects.reset();
    window.App.chatList.sync();
    draw();
    expect(document.querySelectorAll("#projectPage .tasks-row")).toHaveLength(0);
    expect(document.getElementById("projectPageInner").hidden).toBe(true);
  });
});

describe("the project chat", () => {
  const next = { device: MAC, access: "folder", id: "f".repeat(12) };

  it("is the next message of the new chat, and of no other one", () => {
    const { window, document, calls, projects, state } = boot({ next, chats: [row(1, 1)] });
    expect(projects.leads()).toBe(false);
    document.getElementById("projectPageAsk").click();
    expect(calls.start).toHaveBeenCalledOnce();
    expect([projects.leads(), projects.armed()]).toEqual([true, null]);
    expect(document.getElementById("heroProjectName").textContent).toBe("What should get done in shop?");
    // Another model or no folder: an ordinary chat of the project, and the start screen says no more than that.
    state.next = { ...next, access: "own", id: "" };
    state.heard();
    expect([projects.leads(), document.getElementById("heroProjectName").textContent]).toEqual([false, "shop"]);
    state.next = next;
    expect(projects.leads()).toBe(true);
    window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type: "visible" } }));
    expect([projects.leads(), document.body.classList.contains("project-armed")]).toEqual([false, false]);
  });

  it("of the person's own project asks for the folder where none is known", () => {
    const own = { project: OWN, projects: [{ id: OWN, name: "Shop" }] };
    const one = boot({ ...own, next: { ...next, id: "", access: "all" } });
    one.document.getElementById("projectPageAsk").click();
    expect([one.calls.pick.mock.calls[0][0], one.projects.armed(), one.projects.leads()]).toEqual([MAC, OWN, false]);
    expect(one.calls.access).toHaveBeenCalledOnce();
    const two = boot({ ...own, next });
    two.document.getElementById("projectPageAsk").click();
    expect([two.projects.armed(), two.projects.leads(), two.calls.access.mock.calls.length]).toEqual([OWN, true, 0]);
  });
});
