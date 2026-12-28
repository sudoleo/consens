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

// `comes`: what an opening leads to (firebase.js openBookmark). `before`: the chat the page was opened from.
function boot({ chats = [], tasks = [], project = FOLDER, device = {}, next = null, projects = [], comes = () => true, before = "", view = {}, status = "ready", temporary = {} } = {}) {
  const state = { tasks, next, status, devices: [{ id: MAC, name: "Mac", online: true, coordinates: true, ...device }], heard: null, changed: null,
    view: { shown: before, opening: "", awaited: false, intent: 0, ...view } };
  let window;
  const said = (type) => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type } }));
  const open = vi.fn(async (id, options) => {
    if (!options?.unasked) state.view.intent += 1;
    const there = await comes(id);
    if (there) { state.view.shown = id; said("saved-view"); }
    return there;
  });
  const calls = { open, suggest: vi.fn(), stop: vi.fn(), drop: vi.fn(), request: vi.fn(async () => ({})), start: vi.fn(), pick: vi.fn(), access: vi.fn(), leave: vi.fn() };
  const { document } = { window } = loadScripts(["static/js/app-core.js", "static/js/popover.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/chat-about.js",
    "static/js/task-rows.js", "static/js/project-page.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden></button><input id="chatSearch"><span id="heroProjectName"></span><textarea id="questionInput"></textarea>
      <div id="bookmarksContainer">${chats.map((meta) => `<div class="bookmark" data-id="${meta.id}"><p></p><button class="bookmark-menu-button"></button></div>`).join("")}<button id="bookmarksLoadMore"></button></div>${PAGE}`,
    before(win) {
      win.bookmarksData = chats;
      win.Date.now = () => NOW;
      win.location.hash = `#${encodeURIComponent(project)}`;
      win.openBookmark = calls.open;
      win.document.addEventListener("click", (event) => { if (event.target.id === "newRunButton") Object.assign(state.view, { shown: "", opening: "", intent: state.view.intent + 1 }); });
      win.matchMedia = () => ({ matches: false, addEventListener() {} });
      win.__consensioAuthState = { known: true, uid: "u1" };
      win.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ bookmarks: [] }) }));
      const parts = (id) => { const [, computer, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device: computer, chat: own } : null; };
      const folderOf = (id) => (parts(id) ? { key: FOLDER, id: FOLDER.slice(17), name: "shop", device: MAC, place: "~/dev/shop" } : null);
      win.App = {
        runRegistry: { visible: () => null, getSelectedConversationIdentity: () => (state.view.shown ? { bookmarkId: state.view.shown } : null), opening: () => state.view.opening, awaited: () => state.view.awaited, intent: () => state.view.intent },
        temporaryChat: { current: () => null, armed: () => false, arm() {}, ...temporary }, agentChat: { suggest: calls.suggest },
        connect: { PROVIDERS: { claude: { name: "Claude", family: "Anthropic" } }, chat: parts, author: () => "claude", isTemporary: () => false, status: () => state.status, allowed: () => ["claude"],
          devices: () => state.devices, deviceName: () => "Mac", request: calls.request, subscribe(listener) { state.heard = listener; } },
        connectTasks: { all: () => state.tasks, get: (id) => state.tasks.find((task) => task.id === id) || null, gist: (id) => `Gist ${id.slice(-1)}`, connected: () => true, line: (task) => `${task.state} words`, age: () => "2 min", sentAt: () => 0,
          canResume: (task) => task.state === "failed", freeAt: () => 0, stop: calls.stop, resume: vi.fn(), subscribe(listener) { state.changed = listener; } },
        connectFolders: { ofRow: (row) => folderOf(row.dataset.id), decorate() {}, start: calls.start, pick: calls.pick,
          projects: (rows) => (rows.length ? [{ id: FOLDER, name: "shop", hint: "", folder: folderOf(rows[0].dataset.id), rows }] : []) },
        connectAccess: { next: () => state.next, open: calls.access, along() {} },
        watch: { leave: calls.leave }, planLater: { drop: calls.drop, button: () => null },
        createModelMark: () => win.document.createElement("i"), inbox: { on: () => false, when: () => "Mon" },
      };
    },
  });
  window.App.chatProjects.adopt(projects);
  document.getElementById("projectPage").hidden = false;
  window.App.chatList.sync();
  const draw = () => window.App.projectPage.render();
  draw();
  const body = document.body.classList;
  return { window, document, state, calls, draw, said, projects: window.App.chatProjects, field: () => body.contains("is-project-laid"), changed: (page) => window.dispatchEvent(new window.CustomEvent("consensio:view-changed", { detail: { page } })) };
}

const row = (number, hours, more = {}) => ({ id: chat(number), title: `Chat ${number}`, timestamp: at(hours), ...more });
const task = (number, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, state, plan: "claude", since: NOW - 60000, ended: ["done", "failed"].includes(state) ? NOW - number * 1000 : 0, device: MAC, ...more });
const lines = (document, host = "projectPageBody") => [...document.querySelectorAll(`#${host} .tasks-row`)].map((line) => ["name", "time"].map((part) => line.querySelector(`.tasks-${part}`).textContent).join(": "));
const over = (document) => (document.getElementById("projectPageDone").hidden ? "" : document.getElementById("projectPageDone").textContent.trim());
const menu = (document) => { document.getElementById("projectPageMenu").click(); return [...document.querySelectorAll(".bookmark-menu > *")].map((item) => item.textContent); };
const pick = (document, label) => [...document.querySelectorAll(".bookmark-menu-item")].find((item) => item.textContent === label).click();

// The older chats of an own project are asked for with the page: they come before the window goes.
afterEach(() => new Promise((resolve) => setTimeout(resolve)));

describe("the page of a project", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("is one line for each open chat, whoever waits for the person first, and one for all that is over", () => {
    const { document } = boot({ chats: [1, 2, 3, 4, 5, 6, 7].map((number) => row(number, number === 6 ? 80 : 1)),
      tasks: [task(1, "running"), task(2, "queued"), task(3, "failed"), task(4, "done"), task(5, "asking", { asks: "Which one?" }), task(7, "failed", { code: "limit_reached" })] });
    expect(lines(document)).toEqual(["Chat 5: Needs you", "Chat 3: Failed", "Chat 7: Limit reached", "Chat 1: Working", "Chat 2: Waiting"]);
    expect(document.querySelectorAll("#projectPage :is(h2, .tasks-go:not([hidden]))")).toHaveLength(0);
    expect(document.querySelector("#projectPage h1").textContent).toBe("shop");
    // What was not looked at yet is over all the same.
    expect(over(document)).toBe("2 done");
  });

  it("unfolds what is over on a click", () => {
    const { document } = boot({ chats: [row(1, 48), row(2, 72)] });
    expect(lines(document, "projectPageOver")).toEqual([]);
    document.getElementById("projectPageDone").click();
    expect(lines(document, "projectPageOver")).toEqual(["Chat 1: Mon", "Chat 2: Mon"]);
    expect(document.getElementById("projectPageDone").getAttribute("aria-expanded")).toBe("true");
  });

  it("moves a chat along as its answer goes on", async () => {
    const { document, state } = boot({ chats: [row(1, 1)], tasks: [task(1, "running")] });
    expect([lines(document), over(document)]).toEqual([["Chat 1: Working"], ""]);
    state.tasks = [task(1, "done")];
    state.changed({});
    await vi.waitFor(() => expect([lines(document), over(document)]).toEqual([[], "1 done"]));
  });

  it("lays the project chat behind it, which is no line of the list", async () => {
    const { document, calls, draw, state, field } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 1)], tasks: [task(1, "asking"), task(2, "running")] });
    expect(lines(document)).toEqual(["Chat 2: Working"]);
    expect(calls.open.mock.calls).toEqual([[chat(1), { quiet: true, unasked: true }]]);
    const way = document.getElementById("projectPageChat");
    expect([way.hidden, way.hasAttribute("data-asks")]).toEqual([false, true]);
    await vi.waitFor(() => expect(field()).toBe(true));
    way.click();
    expect(calls.leave).toHaveBeenCalledOnce();
    state.tasks = [];
    draw();
    expect([way.hasAttribute("data-asks"), calls.open.mock.calls.length]).toEqual([false, 1]);
  });

  it("has no field while the chat behind it is not the project's", async () => {
    let come;
    const { state, calls, draw, said, field, projects, window, document } = boot({ chats: [row(1, 1, { coordinates: true })], before: "x", view: { opening: "x" }, comes: () => new Promise((resolve) => { come = resolve; }) });
    // Another chat still loads: any choice comes first.
    expect([calls.open.mock.calls.length, field()]).toEqual([0, false]);
    state.view.opening = "";
    said("opening-failed");
    await vi.waitFor(() => expect(calls.open).toHaveBeenCalledOnce());
    expect([field(), window.App.projectPage.show(), calls.leave.mock.calls.length]).toEqual([false, false, 0]);
    // It is on a computer that is away and was never opened here: asked for once, and by hand it says why.
    come(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    draw();
    expect([calls.open.mock.calls.length, field()]).toEqual([1, false]);
    document.getElementById("projectPageChat").click();
    expect([calls.open.mock.lastCall, projects.viewed()]).toEqual([[chat(1)], FOLDER]);
  });

  it("asks again for a chat that something else came before", async () => {
    let there;
    const { calls, field } = boot({ chats: [row(1, 1, { coordinates: true })], comes: () => { const now = there; there = true; return now; } });
    await vi.waitFor(() => expect([calls.open.mock.calls.length, field()]).toEqual([2, true]));
  });

  it("gets another chat behind it when the one there is taken away", async () => {
    const { state, calls, draw, field } = boot({ chats: [row(1, 1, { coordinates: true })] });
    await vi.waitFor(() => expect(field()).toBe(true));
    Object.assign(state.view, { shown: "", intent: 1 });
    draw();
    expect([calls.open.mock.calls.length, field()]).toEqual([2, false]);
    await vi.waitFor(() => expect(field()).toBe(true));
  });

  it("waits until the computers have answered before it begins a new chat", () => {
    const { state, calls, draw, field, projects } = boot({ chats: [row(1, 1)], status: "loading", device: { coordinates: false }, next: { device: MAC, access: "folder", id: "f".repeat(12) } });
    expect([calls.start.mock.calls.length, field()]).toEqual([0, false]);
    state.status = "ready";
    draw();
    expect([calls.start.mock.calls.length, projects.leads(), field()]).toEqual([1, false, true]);
    // The computer is there only now: the chat becomes the project chat.
    state.devices[0].coordinates = true;
    draw();
    expect([calls.start.mock.calls.length, projects.leads(), field()]).toEqual([2, true, true]);
    draw();
    expect(calls.start).toHaveBeenCalledTimes(2);
  });

  it("changes no setting by being looked at", () => {
    const { calls } = boot({ chats: [row(1, 1)] });
    expect(calls.start.mock.calls.map(([, options]) => options)).toEqual([{ only: true }]);
    const own = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    return vi.waitFor(() => expect(own.calls.pick.mock.calls).toEqual([[MAC, { only: true }]]));
  });

  it("leaves a temporary chat alone, which would be over", () => {
    const { calls, field } = boot({ chats: [row(1, 1)], temporary: { current: () => ({ token: "t" }) } });
    expect([calls.start.mock.calls.length, field()]).toEqual([0, false]);
  });

  it("knows the chat it was opened from until somebody chooses another one or writes", async () => {
    const one = boot({ chats: [row(1, 1, { coordinates: true })], before: "x" });
    const page = one.window.App.projectPage;
    await vi.waitFor(() => expect(one.field()).toBe(true));
    expect(page.before()).toBe("x");
    page.show();
    expect(page.before()).toBeNull();
    const two = boot({ chats: [row(1, 1)], before: "x" });
    expect(two.window.App.projectPage.before()).toBe("x");
    two.state.view.intent += 1;
    expect(two.window.App.projectPage.before()).toBeNull();
    // It stood there already.
    expect(boot({ chats: [row(1, 1, { coordinates: true })], before: chat(1) }).window.App.projectPage.before()).toBeNull();
  });

  it("takes its new chat along when it is left without a word", () => {
    const { document, projects, changed } = boot({ chats: [row(1, 1)], next: { device: MAC, access: "folder", id: "f".repeat(12) } });
    expect(projects.leads()).toBe(true);
    document.getElementById("projectPage").hidden = true;
    changed("");
    expect([projects.leads(), document.body.classList.contains("project-armed")]).toEqual([false, false]);
  });

  it("does not put another chat below words that are being written", () => {
    const { window, document, calls, draw, projects } = boot({ chats: [row(1, 1), row(2, 2)], next: { device: MAC, access: "folder", id: "f".repeat(12) } });
    expect(calls.start).toHaveBeenCalledOnce();
    expect(projects.leads()).toBe(true);
    const field = document.getElementById("questionInput");
    field.value = "Three things";
    window.bookmarksData[0].coordinates = true;
    window.App.chatList.sync();
    draw();
    expect(calls.open).not.toHaveBeenCalled();
    // There is one by now, and one is enough.
    expect(projects.leads()).toBe(false);
    field.value = "";
    draw();
    expect(calls.open).toHaveBeenCalledOnce();
  });

  it("does not take the words of the chat before for some of its own", async () => {
    const { document, calls, draw, window } = boot({ chats: [row(1, 1)], status: "loading" });
    document.getElementById("questionInput").value = "Written elsewhere";
    window.App.connect.status = () => "ready";
    draw();
    window.bookmarksData[0].coordinates = true;
    window.App.chatList.sync();
    draw();
    expect(calls.open).toHaveBeenCalledOnce();
  });

  it("is the start screen with the project's name once it is known that nothing is in it", async () => {
    const { document, projects } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    const empty = () => document.body.classList.contains("is-project-empty");
    expect(empty()).toBe(false);
    await vi.waitFor(() => expect(empty()).toBe(true));
    expect([document.getElementById("heroProjectName").textContent, projects.armed()]).toEqual(["Shop", OWN]);
    // Its options have no other place then.
    expect(projects.viewed()).toBe(OWN);
  });

  it("leaves the list beside it to all chats, until one of its own is opened", () => {
    const { document, calls, draw, projects } = boot({ chats: [row(1, 1), row(2, 1)], tasks: [task(1, "running"), task(2, "asking")] });
    expect(projects.viewed()).toBeNull();
    document.querySelector("#projectPageBody .tasks-open").click();
    expect([calls.open.mock.calls, projects.viewed()]).toEqual([[[chat(2)]], FOLDER]);
    // The answer goes on while the page is still there.
    draw();
    expect(projects.viewed()).toBe(FOLDER);
  });

  it("takes the message of its field into the chat behind it", async () => {
    const { window, calls, projects, field } = boot({ chats: [row(1, 1, { coordinates: true })] });
    await vi.waitFor(() => expect(field()).toBe(true));
    window.App.projectPage.show();
    expect([calls.leave.mock.calls.length, projects.viewed()]).toEqual([1, FOLDER]);
  });

  it("has its name written anew in its head", async () => {
    const { document } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    menu(document);
    pick(document, "Rename");
    const field = document.querySelector(".project-head > input");
    expect(field.value).toBe("Shop");
    field.value = "Store";
    field.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect([document.getElementById("projectPageTitle").textContent, document.querySelector(".project-head > input")]).toEqual(["Store", null]);
  });

  it("has the rest in its menu: where the folder lies, a new chat, and stopping all while something goes on", () => {
    const { document, state, draw } = boot({ chats: [row(1, 1)], tasks: [task(1, "queued")] });
    // The instructions of a folder are the computer's.
    expect(menu(document)).toEqual(["Mac · ~/dev/shop", "New chat", "Stop all", "Hide project"]);
    document.getElementById("projectPageMenu").click();
    expect(document.querySelector(".bookmark-menu")).toBeNull();
    state.tasks = [];
    draw();
    expect(menu(document)).toEqual(["Mac · ~/dev/shop", "New chat", "Hide project"]);
    expect(menu(boot({ chats: [row(1, 1)], tasks: [task(1, "later")] }).document)).toContain("Stop all");
    expect(menu(boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] }).document)).toEqual(["New chat", "Instructions", "Rename", "Delete project"]);
  });

  it("stops the whole project where the computer knows how, and what runs on this page with it", () => {
    const { document, calls } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 2), row(3, 50)], tasks: [task(1, "done"), task(2, "running", { run: "r1" })] });
    menu(document);
    pick(document, "Stop all");
    // Also those that are quiet: a message to one can be on its way.
    expect(calls.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/chats/stop`, { chats: [1, 2, 3].map(HEX) }]]);
    expect(calls.stop.mock.calls).toEqual([[chat(2)]]);
  });

  it("stops them one by one at an older program", () => {
    const { document, calls } = boot({ device: { coordinates: false }, chats: [row(1, 1), row(2, 2), row(3, 3)], tasks: [task(1, "queued"), task(2, "asking"), task(3, "later")] });
    menu(document);
    pick(document, "Stop all");
    expect(calls.request).not.toHaveBeenCalled();
    expect(calls.stop.mock.calls.map(([id]) => id)).toEqual([chat(1), chat(2)]);
    expect(calls.drop.mock.calls).toEqual([[chat(3)]]);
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
    expect(document.querySelectorAll("#projectPage .tasks-row")).toHaveLength(1);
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

  it("is the next message of the new chat below the list, and of no other one", () => {
    const { window, document, calls, projects, state } = boot({ next, chats: [row(1, 1)] });
    expect(calls.start).toHaveBeenCalledOnce();
    expect([projects.leads(), projects.armed(), document.getElementById("heroProjectName").textContent]).toEqual([true, null, "shop"]);
    // Another model or no folder: an ordinary chat of the project.
    state.next = { ...next, access: "own", id: "" };
    expect(projects.leads()).toBe(false);
    state.next = next;
    expect(projects.leads()).toBe(true);
    window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type: "visible" } }));
    expect([projects.leads(), document.body.classList.contains("project-armed")]).toEqual([false, false]);
  });

  it("begins only where a computer that knows of them is there", () => {
    for (const device of [{ coordinates: false }, { online: false }]) expect(boot({ next, device, chats: [row(1, 1)] }).projects.leads()).toBe(false);
  });

  it("of the person's own project waits for a folder, without a window opening by itself", async () => {
    const own = { project: OWN, projects: [{ id: OWN, name: "Shop" }] };
    const one = boot({ ...own, next: { ...next, id: "", access: "all" } });
    // Its older chats first: one of them may be the project chat.
    expect(one.calls.pick).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(one.calls.pick).toHaveBeenCalled());
    expect([one.calls.pick.mock.calls[0][0], one.projects.armed(), one.projects.leads(), one.calls.access.mock.calls.length]).toEqual([MAC, OWN, false, 0]);
    const two = boot({ ...own, next });
    await vi.waitFor(() => expect(two.projects.leads()).toBe(true));
  });

  it("is over with the next new chat", () => {
    const { projects } = boot({ next, chats: [row(1, 1)] });
    expect(projects.leads()).toBe(true);
    projects.newChat(FOLDER);
    expect(projects.leads()).toBe(false);
  });
});
