/**
 * The chat list in groups (static/js/chat-list.js).
 *
 * Pinned chats lead; the others stand under Today, Yesterday, Previous 7
 * days, Previous 30 days, the month, the year. Rows arrive from several
 * modules (firebase.js, run-view.js) that know nothing of headings, so the
 * module has to group whatever lands in the list, write nothing when all is
 * in place, and keep a follow-up's chat where the person found it.
 */

import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 9, 22, 15, 0).getTime();
const DAY = 864e5;

// The module starts on DOMContentLoaded when the page is still parsing (in
// the app it is deferred and starts at once); boot waits for that.
async function boot(bookmarks, rows = bookmarks.map((meta) => meta.id)) {
  const { window, document } = loadScripts(["static/js/chat-list.js"], {
    body: `<div id="bookmarksContainer">${rows
      .map((id) => `<div class="bookmark" data-id="${id}"><p>${id}</p></div>`)
      .join("")}<button id="bookmarksLoadMore"></button></div>`,
    before(win) {
      win.bookmarksData = bookmarks;
      win.Date.now = () => NOW;
    },
  });
  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  return { window, document, chatList: window.App.chatList };
}

function layout(document) {
  return Array.from(document.getElementById("bookmarksContainer").children)
    .filter((node) => !node.hidden && node.style.display !== "none")
    .map((node) => node.dataset.id || node.id || node.textContent);
}

const ago = (days) => new Date(NOW - days * DAY).toISOString();

describe("chat list groups", () => {
  it("names the groups by calendar day, then month, then year", async () => {
    const { chatList } = await boot([]);
    const label = (value) => chatList.groupOf(value, NOW)?.label;
    expect(label(new Date(2026, 9, 22, 0, 1).toISOString())).toBe("Today");
    expect(label(new Date(2026, 9, 21, 23, 59).toISOString())).toBe("Yesterday");
    expect(label(ago(7))).toBe("Previous 7 days");
    expect(label(ago(8))).toBe("Previous 30 days");
    expect(label(ago(31))).toBe("September");
    expect(label(new Date(2025, 11, 30).toISOString())).toBe("2025");
    // Seconds, a Firestore timestamp's parts, and nothing at all.
    expect(label(Math.floor(NOW / 1000))).toBe("Today");
    expect(label({ seconds: Math.floor((NOW - 2 * DAY) / 1000) })).toBe("Previous 7 days");
    expect(chatList.groupOf(null, NOW)).toBeNull();
  });

  it("puts the pinned chats first, the latest pin on top, and every group under its heading", async () => {
    const { document } = await boot([
      { id: "a", timestamp: ago(0) },
      { id: "b", timestamp: ago(1), pinned: true, pinned_at: ago(3) },
      { id: "c", timestamp: ago(3) },
      { id: "d", timestamp: ago(400), pinned: true, pinned_at: ago(0) },
      { id: "e", timestamp: ago(40) },
    ]);
    expect(layout(document)).toEqual([
      "Pinned", "d", "b", "Today", "a", "Previous 7 days", "c", "September", "e", "bookmarksLoadMore",
    ]);
    expect(document.querySelector(".chat-list-heading").tagName).toBe("H3");
  });

  it("groups a row that arrives later and writes nothing when all is in place", async () => {
    const { window, document } = await boot([{ id: "a", timestamp: ago(2) }]);
    const container = document.getElementById("bookmarksContainer");
    // A new run: no saved chat yet, so it is new and goes on top.
    const row = document.createElement("div");
    row.className = "bookmark run-entry";
    row.dataset.id = "run";
    container.append(row);
    await Promise.resolve();
    expect(layout(document)).toEqual(["Today", "run", "Previous 7 days", "a", "bookmarksLoadMore"]);

    const writes = [];
    new window.MutationObserver((records) => writes.push(...records))
      .observe(container, { childList: true, subtree: true, attributes: true });
    window.App.chatList.sync();
    await Promise.resolve();
    expect(writes).toEqual([]);
  });

  it("keeps a chat where it was when a follow-up saves it with a new time", async () => {
    const data = [{ id: "a", timestamp: ago(0) }, { id: "b", timestamp: ago(5) }];
    const { window, document } = await boot(data);
    data[1] = { id: "b", timestamp: new Date(NOW).toISOString() };
    window.App.chatList.sync();
    expect(layout(document)).toEqual(["Today", "a", "Previous 7 days", "b", "bookmarksLoadMore"]);
  });

  it("hides the heading of a group whose chats a search hides", async () => {
    const { document } = await boot([{ id: "a", timestamp: ago(0) }, { id: "b", timestamp: ago(1) }]);
    document.querySelector('[data-id="a"]').style.display = "none";
    await Promise.resolve();
    expect(layout(document)).toEqual(["Yesterday", "b", "bookmarksLoadMore"]);
    document.querySelector('[data-id="a"]').style.display = "";
    await Promise.resolve();
    expect(layout(document)).toEqual(["Today", "a", "Yesterday", "b", "bookmarksLoadMore"]);
  });

  it("returns an unpinned chat to its own date", async () => {
    const data = [
      { id: "a", timestamp: ago(0) },
      { id: "old", timestamp: ago(400), pinned: true, pinned_at: ago(0) },
    ];
    const { window, document } = await boot(data, ["old", "a"]);
    expect(layout(document)).toEqual(["Pinned", "old", "Today", "a", "bookmarksLoadMore"]);
    Object.assign(data[1], { pinned: false, pinned_at: null });
    window.App.chatList.sync();
    expect(layout(document)).toEqual(["Today", "a", "2025", "old", "bookmarksLoadMore"]);
  });
});

// The folders on the user's computers, placed by the list and drawn by
// connect-folders.js (docs/connect.md "Oberfläche").
describe("folders on the user's computers", () => {
  const MAC = "a".repeat(16), PC = "b".repeat(16);
  const plan = (number, device = MAC) => `pc_${device}_${number}`;
  const WEB = "1".repeat(12), NOTES = "2".repeat(12);

  async function shelf(chats, { projects = {}, tasks = {}, names = {}, rows, account = [] } = {}) {
    const state = { projects, picked: [], models: [], pick: `x#${MAC}`, tasks };
    const { window, document } = loadScripts(["static/js/sidebar-order.js", "static/js/chat-projects.js", "static/js/connect-folders.js", "static/js/chat-list.js"], {
      body: `<button id="newRunButton"></button><input id="chatSearch"><div id="bookmarksContainer">${(rows || chats.map(({ id }) => id))
        .map((id) => `<div class="bookmark" data-id="${id}"><p>${id}</p></div>`).join("")}</div>`,
      before(win) {
        win.bookmarksData = chats;
        win.Date.now = () => NOW;
        win.App = {
          t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), motion: { reduced: () => true },
          connect: { chat: (id) => { const [, device, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device, chat: own } : null; },
            project: (id) => state.projects[id] || null, deviceName: (id) => (id === MAC ? "Mac" : "PC"),
            entry: (id) => ({ device_id: String(id).split("#")[1] }), firstReady: (plans, device) => ({ model_id: "m", device_id: device }) },
          connectAccess: { of: (id) => ({ folders: Object.entries(names).map(([key, name]) => ({ id: key, name })) }), choose: (...given) => state.picked.push(given) },
          connectTasks: { connected: () => true, groupOf: (id) => state.tasks[id] || "", get: () => null, dress() {} },
          agentChat: { pick: () => state.pick, choosePlan: (model) => state.models.push(model.device_id) },
        };
      },
    });
    if (document.readyState === "loading") await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    window.App.chatProjects.adopt(account);
    window.App.chatList.sync();
    const seen = () => Array.from(document.getElementById("bookmarksContainer").children)
      .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
      .map((node) => node.dataset.id || node.querySelector("h3, .chat-project-name")?.textContent || node.textContent);
    return { window, document, state, seen, folder: (name) => [...document.querySelectorAll(".connect-folder")].find((node) => node.textContent.includes(name)) };
  }
  const inFolder = (id, name, access = "folder") => ({ access, id, name });

  it("keeps account projects separate and groups working folders under their dates", async () => {
    const { seen } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(1) }, { id: "c", timestamp: ago(0) }, { id: "p", timestamp: ago(2), project_id: "one" }],
      { projects: { [plan(1)]: inFolder("", "", "own"), [plan(2)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }] });
    expect(seen()).toEqual(["Projects", "Umzug", "Today", plan(1), "c", "Yesterday", "website", plan(2)]);
  });

  it("keeps the order per account, with new chats in their chronological slot and searches read-only", async () => {
    const { window, seen, document } = await shelf([{ id: "a", timestamp: NOW - 2000 }, { id: "b", timestamp: NOW - 3000 }],
      { account: [{ id: "one", name: "One" }, { id: "two", name: "Two" }] });
    window.auth = { currentUser: { uid: "first" } };
    window.App.chatList.sync();
    const up = selector => document.querySelector(selector).dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, shiftKey: true, bubbles: true }));
    up('[data-project-id="one"] .chat-project-toggle');
    up('[data-id="b"]');
    expect(seen()).toEqual(["Projects", "One", "Two", "Today", "b", "a"]);
    // Alt alone opens the chat above or below and moves nothing.
    const alone = new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true });
    document.querySelector('[data-id="b"]').dispatchEvent(alone);
    expect(alone.defaultPrevented).toBe(false);
    expect(seen()).toEqual(["Projects", "One", "Two", "Today", "b", "a"]);
    document.getElementById("chatSearch").value = "query";
    up('[data-id="a"]');
    document.getElementById("chatSearch").value = "";
    window.bookmarksData.push({ id: "new", timestamp: NOW });
    document.getElementById("bookmarksContainer").insertAdjacentHTML("beforeend", '<div class="bookmark" data-id="new"></div>');
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "One", "Two", "Today", "new", "b", "a"]);
    window.auth.currentUser.uid = "second";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "Two", "One", "Today", "new", "a", "b"]);
    window.auth.currentUser.uid = "first";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "One", "Two", "Today", "new", "b", "a"]);
  });

  it("shows the newest five, the open one with them, and the rest on a click", async () => {
    const chats = Array.from({ length: 9 }, (_, number) => ({ id: plan(number), timestamp: NOW - number * 60000 }));
    const { seen, document, window } = await shelf(chats, { projects: Object.fromEntries(chats.map(({ id }) => [id, inFolder(WEB, "website")])) });
    const first = (count) => ["Today", "website", ...chats.slice(0, count).map(({ id }) => id)];
    expect(seen()).toEqual([...first(5), "Show all 9 chats"]);
    document.querySelector(`[data-id="${plan(6)}"]`).classList.add("is-active");
    window.App.chatList.sync();
    expect(seen()).toEqual([...first(7), "Show all 9 chats"]);
    document.querySelector(".connect-folder-more").click();
    expect(seen()).toEqual(first(9));
  });

  it("does not leave an empty folder while a chat runs or is pinned", async () => {
    const { seen, state, window } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(0), pinned: true }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(2)]: inFolder(NOTES, "notizen") }, tasks: { [plan(1)]: "running" } });
    expect(seen()).toEqual(["Running", plan(1), "Pinned", plan(2)]);
    state.tasks = {};
    window.App.chatList.sync();
    expect(seen()).toEqual(["Pinned", plan(2), "Today", "website", plan(1)]);
  });

  it("closes to one row, remembers it, and opens for a search", async () => {
    const { seen, folder, window, document } = await shelf([{ id: plan(1), timestamp: ago(0) }], { projects: { [plan(1)]: inFolder(WEB, "website") } });
    folder("website").querySelector(".chat-project-toggle").click();
    expect(seen()).toEqual(["Today", "website"]);
    expect(JSON.parse(window.localStorage.getItem("consensio.closedFolders.v1"))).toEqual([`${MAC}/${WEB}/today`]);
    document.getElementById("chatSearch").value = "web";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "website", plan(1)]);
    document.getElementById("chatSearch").value = "nothing like it";
    document.querySelector(`[data-id="${plan(1)}"]`).style.display = "none";
    window.App.chatList.sync();
    expect(seen()).toEqual([]);
  });

  it("tells folders of the same name on two computers apart and follows a new name", async () => {
    const chats = [{ id: plan(1), timestamp: ago(0) }, { id: plan(1, PC), timestamp: ago(1) }, { id: plan(3), timestamp: ago(2) }];
    const { seen } = await shelf(chats, { names: { [NOTES]: "ideen" },
      projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(WEB, "website"), [plan(3)]: inFolder(NOTES, "notizen") } });
    expect(seen()).toEqual(["Today", "website · Mac", plan(1), "Yesterday", "website · PC", plan(1, PC), "Previous 7 days", "ideen", plan(3)]);
  });

  it("keeps separate blocks apart and reorders a block without changing any folder", async () => {
    const ids = [plan(1), plan(2), "plain", plan(3)];
    const { window, seen, folder, document } = await shelf(ids.map((id, i) => ({ id, timestamp: NOW - i * 1000 })),
      { projects: Object.fromEntries(ids.filter(id => id !== "plain").map(id => [id, inFolder(WEB, "site")])) });
    expect(seen()).toEqual(["Today", "site", plan(1), plan(2), "plain", "site", plan(3)]);
    const controls = document.querySelectorAll(".connect-folder .chat-project-toggle");
    controls[1].click();
    expect(seen()).toEqual(["Today", "site", plan(1), plan(2), "plain", "site"]);
    controls[1].click();
    folder("site").querySelector("button").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, shiftKey: true, bubbles: true }));
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "plain", "site", plan(1), plan(2), plan(3)]);
  });

  it("starts a chat there, with a model of that computer", async () => {
    const { folder, state, document } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(1, PC), timestamp: ago(1) }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(NOTES, "notizen") } });
    let started = 0;
    document.getElementById("newRunButton").addEventListener("click", () => { started += 1; });
    folder("website").querySelector(".connect-folder-new").click();
    expect([started, state.models, state.picked]).toEqual([1, [], [["folder", { id: WEB, name: "website" }, MAC]]]);
    folder("notizen").querySelector(".connect-folder-new").click();
    expect([started, state.models, state.picked[1]]).toEqual([2, [PC], ["folder", { id: NOTES, name: "notizen" }, PC]]);
    // What counts is the pick of the new chat, not that of the one that was open.
    state.pick = `x#${PC}`;
    document.getElementById("newRunButton").addEventListener("click", () => { state.pick = `x#${MAC}`; });
    folder("notizen").querySelector(".connect-folder-new").click();
    expect(state.models).toEqual([PC, PC]);
  });

  it("knows the folder of a kept chat until its computer says something else", async () => {
    const { seen, state, window } = await shelf([{ id: plan(1), timestamp: ago(0) }]);
    expect(seen()).toEqual(["Today", plan(1)]);
    window.App.connectFolders.keep(plan(1), { id: "../etc", name: "x" });
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", plan(1)]);
    window.App.connectFolders.keep(plan(1), { id: WEB, name: "website" });
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "website", plan(1)]);
    state.projects = { [plan(1)]: inFolder("", "", "own") };
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", plan(1)]);
  });
});

describe("from chat to chat with the keyboard", () => {
  async function list() {
    const ctx = await boot(["a", "b", "c", "d"].map((id, index) => ({ id, timestamp: ago(index) })));
    const { document } = ctx;
    const row = id => document.querySelector(`.bookmark[data-id="${id}"]`);
    document.querySelectorAll(".bookmark > p").forEach(label => { label.setAttribute("role", "button"); label.tabIndex = 0; });
    row("c").classList.add("is-undo-pending");
    const press = (key, init = {}) => {
      const event = new ctx.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return { ...ctx, row, press, focused: () => document.activeElement.textContent };
  }

  it("moves through the rows with the arrow keys, over what is out of sight", async () => {
    const { row, press, focused } = await list();
    row("a").querySelector("p").focus();
    press("ArrowDown");
    expect(focused()).toBe("b");
    press("ArrowDown");
    expect(focused()).toBe("d");
    // The end of the list: the key scrolls, as ever.
    expect(press("ArrowDown")).toBe(false);
    press("ArrowUp");
    expect(focused()).toBe("b");
    expect(press("ArrowUp", { altKey: true })).toBe(false);
  });

  it("opens the chat above and below the open one", async () => {
    const { row, chatList, document } = await list();
    const opened = [];
    document.addEventListener("click", event => opened.push(event.target.closest(".bookmark").dataset.id));
    expect(chatList.neighbour(-1)).toBeNull();
    chatList.openNeighbour(1);
    row("b").classList.add("is-active");
    chatList.openNeighbour(1);
    chatList.openNeighbour(-1);
    expect(opened).toEqual(["a", "d", "a"]);
  });
});
