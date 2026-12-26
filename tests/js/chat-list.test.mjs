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
  it("does not sort loose chats on selection but keeps grouping changes", async () => {
    const { window, document } = await boot([{ id: "a", timestamp: ago(0) }, { id: "b", timestamp: ago(1) }]);
    let orders = 0;
    window.App.projectInstructions = { show() { orders++; } };
    const [a, b] = document.querySelectorAll(".bookmark");
    a.classList.add("is-active");
    await Promise.resolve();
    a.classList.remove("is-active");
    b.classList.add("is-loading", "is-active");
    await Promise.resolve();
    expect(orders).toBe(0);
    b.classList.remove("is-loading");
    b.classList.add("is-undo-pending");
    await Promise.resolve();
    expect(orders).toBe(1);
    a.classList.add("in-project");
    a.classList.add("is-active");
    await Promise.resolve();
    expect(orders).toBe(2);
    window.close();
  });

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

// The folders on the user's computers stand among the projects: found by
// connect-folders.js, drawn by chat-projects.js, placed by the list
// (docs/connect.md "Ordner sind Projekte").
describe("folders on the user's computers", () => {
  const MAC = "a".repeat(16), PC = "b".repeat(16);
  const plan = (number, device = MAC) => `pc_${device}_${number}`;
  const WEB = "1".repeat(12), NOTES = "2".repeat(12);

  async function shelf(chats, { projects = {}, sent = {}, names = {}, places = {}, rows, account = [], placed = {}, stored = {} } = {}) {
    const state = { projects, picked: [], along: [], models: [], pick: `x#${MAC}`, sent };
    const { window, document } = loadScripts(["static/js/sidebar-order.js", "static/js/chat-projects.js", "static/js/connect-folders.js", "static/js/chat-list.js"], {
      body: `<button id="newRunButton"></button><input id="chatSearch"><div id="bookmarksContainer">${(rows || chats.map(({ id }) => id))
        .map((id) => `<div class="bookmark" data-id="${id}"><p>${id}</p></div>`).join("")}</div>`,
      before(win) {
        win.bookmarksData = chats;
        win.Date.now = () => NOW;
        for (const [key, value] of Object.entries(stored)) win.localStorage.setItem(key, JSON.stringify(value));
        win.App = {
          t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), motion: { reduced: () => true },
          connect: { chat: (id) => { const [, device, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device, chat: own } : null; },
            project: (id) => state.projects[id] || null, deviceName: (id) => (id === MAC ? "Mac" : "PC"),
            entry: (id) => ({ device_id: String(id).split("#")[1] }), firstReady: (plans, device) => ({ model_id: "m", device_id: device }) },
          connectAccess: { of: (id) => ({ folders: Object.entries(names).map(([key, name]) => ({ id: key, name, place: places[key] })) }), next: () => state.next, choose: (...given) => { state.picked.push(given); state.next = { device: given[2], id: given[1].id, access: "folder" }; }, along: (chat) => state.along.push(chat) },
          connectTasks: { sentAt: (id) => state.sent[id] || 0, dress() {} },
          agentChat: { pick: () => state.pick, choosePlan: (model) => state.models.push(model.device_id) },
        };
      },
    });
    if (document.readyState === "loading") await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    window.App.chatProjects.adopt(account, { placed });
    window.App.chatList.sync();
    const seen = () => Array.from(document.getElementById("bookmarksContainer").children)
      .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
      .map((node) => node.dataset.id || [node.querySelector("h3, .chat-project-name")?.textContent || node.textContent, node.querySelector(".chat-project-hint")?.textContent].filter(Boolean).join(" | "));
    return { window, document, state, seen, folder: (name) => [...document.querySelectorAll(".connect-folder")].find((node) => node.textContent.includes(name)) };
  }
  const inFolder = (id, name, access = "folder") => ({ access, id, name });

  it("puts folders and the person's own projects into one list, the last used first, and only loose chats under dates", async () => {
    const { seen, document } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(1) }, { id: "c", timestamp: ago(0) }, { id: "p", timestamp: ago(2), project_id: "one" }],
      { projects: { [plan(1)]: inFolder("", "", "own"), [plan(2)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }, { id: "two", name: "Neu", created_at: ago(0) }] });
    expect(seen()).toEqual(["Projects", "Neu", "website", "Umzug", "Today", plan(1), "c"]);
    // The same row, whichever kind it is.
    const parts = (node) => [...node.children].map((child) => child.className);
    expect(parts(document.querySelector(".connect-folder"))).toEqual(parts(document.querySelector('[data-project-id="one"]')));
  });

  it("opens a folder by itself where a chat of today works in it, two at most, and keeps what was decided", async () => {
    const id = (number) => String(number).repeat(12);
    const chats = [1, 2, 3, 4, 5].map((number) => ({ id: plan(number), timestamp: number === 2 ? ago(3) : NOW - number * 1000 }));
    const { document, window } = await shelf(chats, { projects: Object.fromEntries(chats.map((chat, index) => [chat.id, inFolder(id(index + 1), `f${index + 1}`)])) });
    const open = () => [...document.querySelectorAll(".chat-project.is-open")].map((node) => node.textContent).sort();
    expect(open()).toEqual(["f1", "f3"]);
    window.App.chatList.sync();
    expect(open()).toEqual(["f1", "f3"]);
    expect(JSON.parse(window.localStorage.getItem("consensio.closedFolders.v1")).sort()).toEqual([`${MAC}/${id(2)}`, `${MAC}/${id(4)}`, `${MAC}/${id(5)}`]);
  });

  it("shows six projects and the rest on a click, never without the one the open chat stands in", async () => {
    const account = Array.from({ length: 9 }, (_, number) => ({ id: `p${number}`, name: `P${number}`, created_at: ago(number) }));
    const { seen, document, window } = await shelf([{ id: "c", timestamp: ago(20), project_id: "p8" }], { account });
    const names = (...numbers) => ["Projects", ...numbers.map((number) => `P${number}`)];
    expect(seen()).toEqual([...names(0, 1, 2, 3, 4, 5), "Show more"]);
    document.querySelector('[data-id="c"]').classList.add("is-active");
    window.App.chatList.sync();
    expect(seen()).toEqual([...names(0, 1, 2, 3, 4, 5, 8), "Show more"]);
    // Whoever opens another chat does not see it go.
    document.querySelector('[data-id="c"]').classList.remove("is-active");
    window.App.chatList.sync();
    expect(seen()).toEqual([...names(0, 1, 2, 3, 4, 5, 8), "Show more"]);
    document.querySelector(".chat-projects-more").click();
    expect(seen()).toEqual([...names(0, 1, 2, 3, 4, 5, 6, 7, 8), "Show less"]);
    document.querySelector(".chat-projects-more").click();
    expect(seen()).toEqual([...names(0, 1, 2, 3, 4, 5), "Show more"]);
    document.getElementById("chatSearch").value = "p";
    window.App.chatList.sync();
    expect(seen().slice(0, 9)).toEqual(names(0, 1, 2, 3, 4, 5, 6, 7));
  });

  it("puts a chat only where the person laid it, and gives it back to its folder", async () => {
    const { seen, window } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: NOW - 1000 }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(2)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }], placed: { 1: "one" }, stored: { projects_open: ["one"] } });
    expect(seen()).toEqual(["Projects", "website", plan(2), "Umzug", plan(1)]);
    window.bookmarksData[0].project_id = null;
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "website", plan(1), plan(2), "Umzug", "New chat"]);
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

  it("a new chat of a project begins like its last one on a computer", async () => {
    const { window, state } = await shelf([{ id: "c", timestamp: ago(0), project_id: "one" }, { id: plan(1), timestamp: ago(2) }, { id: plan(2), timestamp: ago(1) }],
      { account: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], placed: { 1: "one", 2: "one" } });
    window.App.chatProjects.arm("one");
    window.App.chatProjects.disarm();
    window.App.chatProjects.arm("two");
    expect(state.along).toEqual([plan(2), null, null]);
  });

  it("takes a chat into the project it is let go on, also one that stands alone under its date", async () => {
    const { window, document } = await shelf([{ id: "a", timestamp: ago(0) }, { id: "in", timestamp: ago(1), project_id: "one" }],
      { account: [{ id: "one", name: "One" }, { id: "two", name: "Two" }] });
    window.auth = { currentUser: { uid: "first", getIdToken: async () => "token" } };
    window.App.authState = { generation: 1 };
    window.App.chatList.endPress ||= () => {};
    window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    document.getElementById("bookmarksContainer").outerHTML = `<div class="sidebar-content">${document.getElementById("bookmarksContainer").outerHTML}</div>`;
    window.App.chatList.sync();
    const port = document.querySelector(".sidebar-content");
    port.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 260, width: 260, height: 800 });
    const say = (type, target, at = {}) => target.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...at }), { isPrimary: true, pointerId: 1, pointerType: "mouse" }));
    const drag = async (id, over) => {
      document.elementFromPoint = () => over();
      say("pointerdown", document.querySelector(`[data-id="${id}"]`), { clientX: 20, clientY: 300 });
      say("pointermove", document, { clientX: 20, clientY: 200 });
      say("pointermove", document, { clientX: 20, clientY: 190 });
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
      const lit = [...document.querySelectorAll("[data-drop]")].map((node) => node.dataset.projectId);
      say("pointerup", document, { clientX: 20, clientY: 190 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(document.querySelectorAll("[data-drop], .sidebar-drag-ghost")).toHaveLength(0);
      return lit;
    };
    const home = (id) => window.bookmarksData.find((item) => item.id === id).project_id ?? null;
    const row = (id) => () => document.querySelector(`.chat-project[data-project-id="${id}"]`);
    // Nothing happens where it already is.
    expect([await drag("in", row("one")), home("in")]).toEqual([[], "one"]);
    expect([await drag("a", row("two")), home("a")]).toEqual([["two"], "two"]);
    // A chat of the project stands for it.
    window.App.chatProjects.arm("one");
    expect([await drag("a", () => document.querySelector('[data-id="in"]')), home("a")]).toEqual([["one"], "one"]);
  });

  it("shows the newest five, the open one with them, and the rest on a click", async () => {
    const chats = Array.from({ length: 9 }, (_, number) => ({ id: plan(number), timestamp: NOW - number * 60000 }));
    const { seen, document, window } = await shelf(chats, { projects: Object.fromEntries(chats.map(({ id }) => [id, inFolder(WEB, "website")])) });
    const first = (count) => ["Projects", "website", ...chats.slice(0, count).map(({ id }) => id)];
    expect(seen()).toEqual([...first(5), "Show more"]);
    document.querySelector(`[data-id="${plan(6)}"]`).classList.add("is-active");
    window.App.chatList.sync();
    expect(seen()).toEqual([...first(7), "Show more"]);
    document.querySelector(".chat-project-more").click();
    expect(seen()).toEqual([...first(9), "Show less"]);
    document.querySelector(".chat-project-more").click();
    expect(seen()).toEqual([...first(7), "Show more"]);
  });

  it("does not leave an empty folder while a chat is pinned", async () => {
    const { seen } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(0), pinned: true }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(2)]: inFolder(NOTES, "notizen") } });
    expect(seen()).toEqual(["Projects", "website", plan(1), "Pinned", plan(2)]);
  });

  describe("a new message", () => {
    const at = (seconds) => NOW - 60_000 - seconds * 1000;
    // Sent on another page (connect-tasks.js) or by a run of this one (run-view.js): both say when.
    const ways = [["elsewhere", ({ state }, id, time) => { state.sent[id] = time; }],
      ["here", ({ document }, id, time) => { document.querySelector(`.bookmark[data-id="${id}"]`).dataset.sentAt = String(time); }]];

    it.each(ways)("raises its chat once, inside its project, and the end of its answer moves nothing (%s)", async (_, send) => {
      const made = await shelf([{ id: "plain", timestamp: at(0) }, { id: plan(1), timestamp: at(1) }, { id: plan(2), timestamp: at(2) }, { id: "p1", timestamp: at(3), project_id: "one" },
        { id: "p2", timestamp: at(4), project_id: "one" }, { id: "last", timestamp: at(5) }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(2)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }] });
      const { window, state, seen, document } = made;
      if (!seen().includes("p1")) document.querySelector('[data-project-id="one"] .chat-project-toggle').click();
      expect(seen()).toEqual(["Projects", "website", plan(1), plan(2), "Umzug", "p1", "p2", "Today", "plain", "last"]);
      send(made, plan(2), NOW - 3000);
      send(made, "p2", NOW - 2000);
      window.App.chatList.sync();
      const raised = ["Projects", "website", plan(2), plan(1), "Umzug", "p2", "p1", "Today", "plain", "last"];
      expect(seen()).toEqual(raised);
      // Over, and saved with the time of its end.
      state.sent = {};
      window.bookmarksData.forEach((meta) => { if ([plan(2), "p2"].includes(meta.id)) meta.timestamp = NOW; });
      window.App.chatList.sync();
      expect(seen()).toEqual(raised);
      send(made, "last", NOW - 1000);
      window.App.chatList.sync();
      expect(seen()).toEqual(["Projects", "website", plan(2), plan(1), "Umzug", "p2", "p1", "Today", "last", "plain"]);
    });

    it("moves its project only while nobody can see the list, and brings one out of sight into it", async () => {
      const account = Array.from({ length: 8 }, (_, number) => ({ id: `p${number}`, name: `P${number}`, created_at: ago(number + 1) }));
      const { window, document, state, seen } = await shelf([{ id: "c", timestamp: ago(20), project_id: "p7" }, { id: "d", timestamp: ago(20), project_id: "p3" }], { account });
      const names = (...numbers) => ["Projects", ...numbers.map((number) => `P${number}`), "Show more"];
      state.sent = { c: NOW - 2000, d: NOW - 1000 };
      window.App.chatList.sync();
      expect(seen()).toEqual(names(0, 1, 2, 3, 4, 5, 7));
      const look = (hidden) => { Object.defineProperty(document, "hidden", { value: hidden, configurable: true }); document.dispatchEvent(new window.Event("visibilitychange")); };
      look(false);
      expect(seen()).toEqual(names(0, 1, 2, 3, 4, 5, 7));
      look(true);
      look(false);
      expect(seen()).toEqual(names(3, 7, 0, 1, 2, 4));
    });

    it("lets a loose chat glide into the folder it got, but not under a pointer or beside someone who types", async () => {
      const { window, document, state, seen } = await shelf([{ id: plan(1), timestamp: at(1) }, { id: "b", timestamp: at(2) }]);
      const list = document.getElementById("bookmarksContainer"), before = ["Today", plan(1), "b"];
      expect(seen()).toEqual(before);
      state.projects = { [plan(1)]: inFolder(WEB, "website") };
      list.dispatchEvent(Object.assign(new window.Event("pointerenter"), { pointerType: "mouse" }));
      window.App.chatList.sync();
      expect(seen()).toEqual(before);
      document.body.append(document.createElement("textarea"));
      document.querySelector("textarea").dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
      list.dispatchEvent(Object.assign(new window.Event("pointerleave"), { pointerType: "mouse" }));
      expect(seen()).toEqual(before);
      window.Date.now = () => NOW + 2000;
      window.App.chatList.sync();
      expect(seen()).toEqual(["Projects", "website", plan(1), "Today", "b"]);
    });

    it("leaves a pinned chat where the person put it, and waits while a pointer is on the list", async () => {
      const { window, document, state, seen } = await shelf([{ id: "pin1", timestamp: at(0), pinned: true, pinned_at: at(0) }, { id: "pin2", timestamp: at(1), pinned: true, pinned_at: at(1) },
        { id: "a", timestamp: at(2) }, { id: "b", timestamp: at(3) }]);
      const list = document.getElementById("bookmarksContainer");
      const pointer = (type) => list.dispatchEvent(Object.assign(new window.Event(type), { pointerType: "mouse" }));
      pointer("pointerenter");
      state.sent = { pin2: NOW - 1000, b: NOW - 1000 };
      window.App.chatList.sync();
      expect(seen()).toEqual(["Pinned", "pin1", "pin2", "Today", "a", "b"]);
      pointer("pointerleave");
      expect(seen()).toEqual(["Pinned", "pin1", "pin2", "Today", "b", "a"]);
    });

    it("comes before an order made by hand, and an order made by hand comes before it", async () => {
      const { window, document, state, seen } = await shelf(["a", "b", "c"].map((id, index) => ({ id, timestamp: at(index) })));
      const up = (id) => document.querySelector(`[data-id="${id}"]`).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, shiftKey: true, bubbles: true }));
      up("b");
      expect(seen()).toEqual(["Today", "b", "a", "c"]);
      state.sent = { c: NOW - 1000 };
      window.App.chatList.sync();
      expect(seen()).toEqual(["Today", "c", "b", "a"]);
      up("b");
      expect(seen()).toEqual(["Today", "b", "c", "a"]);
      window.App.chatList.sync();
      expect(seen()).toEqual(["Today", "b", "c", "a"]);
    });
  });

  it("closes to one row, remembers it, and opens for a search", async () => {
    const { seen, folder, window, document } = await shelf([{ id: plan(1), timestamp: ago(0) }], { projects: { [plan(1)]: inFolder(WEB, "website") } });
    folder("website").querySelector(".chat-project-toggle").click();
    expect(seen()).toEqual(["Projects", "website"]);
    expect(JSON.parse(window.localStorage.getItem("consensio.closedFolders.v1"))).toEqual([`${MAC}/${WEB}`]);
    document.getElementById("chatSearch").value = "web";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "website", plan(1)]);
    document.getElementById("chatSearch").value = "nothing like it";
    document.querySelector(`[data-id="${plan(1)}"]`).style.display = "none";
    window.App.chatList.sync();
    expect(seen()).toEqual([]);
  });

  it("tells folders of the same name apart, and only those, and follows a new name", async () => {
    const TWIN = "3".repeat(12);
    const chats = [{ id: plan(1), timestamp: ago(1) }, { id: plan(1, PC), timestamp: ago(2) }, { id: plan(3), timestamp: ago(3) }, { id: plan(4), timestamp: ago(4) }, { id: plan(5), timestamp: ago(5) }];
    const { seen, document } = await shelf(chats, { names: { [NOTES]: "ideen", [WEB]: "website", [TWIN]: "ideen" }, places: { [NOTES]: "Projekte", [TWIN]: "Alt" }, account: [{ id: "one", name: "Laden", created_at: ago(9) }],
      projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(WEB, "website"), [plan(3)]: inFolder(NOTES, "notizen"), [plan(4)]: inFolder(TWIN, "ideen"), [plan(5)]: inFolder("4".repeat(12), "Laden") } });
    expect(seen()).toEqual(["Projects", "website | Mac", "website | PC", "ideen | Projekte", "ideen | Alt", "Laden | Mac", "Laden"]);
    expect(document.querySelector(".connect-folder .bookmark-menu-button").getAttribute("aria-label")).toBe("Project options: website · Mac");
  });

  it("orders projects of both kinds by hand", async () => {
    const { window, seen, folder } = await shelf([{ id: plan(1), timestamp: ago(1) }, { id: "p", timestamp: ago(2), project_id: "one" }],
      { projects: { [plan(1)]: inFolder(WEB, "site") }, account: [{ id: "one", name: "Umzug" }] });
    expect(seen()).toEqual(["Projects", "site", "Umzug"]);
    folder("site").querySelector("button").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, shiftKey: true, bubbles: true }));
    expect(seen()).toEqual(["Projects", "Umzug", "site"]);
  });

  it("goes out of the list until a chat begins in it, and its chats stay", async () => {
    const { window, document, seen, folder } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(3) }],
      { projects: Object.fromEntries([1, 2, 3].map((n) => [plan(n), inFolder(WEB, "site")])) });
    let undo;
    window.App.undoNotice = { show: (options) => { undo = options.onAction; return null; } };
    const menu = () => { folder("site").querySelector(".bookmark-menu-button").click(); return [...document.querySelectorAll(".bookmark-menu-item")]; };
    const entries = menu();
    // Nothing here renames or deletes what lies on the computer.
    expect(entries.map((item) => item.dataset.action)).toEqual(["new", "out"]);
    entries[1].click();
    const loose = ["Today", plan(1), "Previous 7 days", plan(2)];
    expect(seen()).toEqual(loose);
    undo();
    expect(seen()).toEqual(["Projects", "site", plan(1), plan(2)]);
    menu()[1].click();
    // An answer in one of its chats is no new chat.
    document.querySelector(`[data-id="${plan(1)}"]`).dataset.sentAt = String(NOW + 1000);
    window.App.chatList.sync();
    expect(seen()).toEqual(loose);
    const row = document.querySelector(".bookmark").cloneNode(true);
    Object.assign(row.dataset, { id: plan(3), listTime: String(NOW + 2000) });
    document.getElementById("bookmarksContainer").append(row);
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "site", plan(3), plan(1), plan(2)]);
  });

  it("holds a chat from its first frame that begins in a folder", async () => {
    const { document, window, seen } = await shelf([{ id: "b", timestamp: ago(0) }]);
    const row = document.createElement("div");
    row.className = "bookmark run-entry";
    Object.assign(row.dataset, { id: "run", planDevice: MAC, folderId: WEB, folderName: "website", sentAt: String(NOW) });
    document.getElementById("bookmarksContainer").prepend(row);
    window.App.chatList.sync();
    expect(seen()).toEqual(["Projects", "website", "run", "Today", "b"]);
  });

  it("starts a chat there, with a model of that computer", async () => {
    const { folder, state, document, window } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(1, PC), timestamp: ago(1) }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(NOTES, "notizen") } });
    let started = 0;
    document.getElementById("newRunButton").addEventListener("click", () => { started += 1; });
    folder("website").querySelector(".chat-project-new").click();
    expect([started, state.models, state.picked]).toEqual([1, [], [["folder", { id: WEB, name: "website" }, MAC]]]);
    folder("notizen").querySelector(".chat-project-new").click();
    expect([started, state.models, state.picked[1]]).toEqual([2, [PC], ["folder", { id: NOTES, name: "notizen" }, PC]]);
    // Where the next chat begins is the one row with a tint, until it begins elsewhere.
    const current = () => [...document.querySelectorAll(".chat-project.is-current")].map((node) => node.textContent);
    expect(current()).toEqual(["notizen"]);
    state.next = { device: PC, id: "", access: "own" };
    window.App.chatList.sync();
    expect(current()).toEqual([]);
    // What counts is the pick of the new chat, not that of the one that was open.
    state.pick = `x#${PC}`;
    document.getElementById("newRunButton").addEventListener("click", () => { state.pick = `x#${MAC}`; });
    folder("notizen").querySelector(".chat-project-new").click();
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
    expect(seen()).toEqual(["Projects", "website", plan(1)]);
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

describe("draft shortcuts", () => {
  it("only links to available chats, including older ones folded by the inbox, without marking them read", async () => {
    const ids = ["old", "unread", "snoozed", "temporary", "undo", "deleting", "hidden", "filtered", "away", "gone"];
    const { window, document } = loadScripts(["static/js/chat-snooze.js", "static/js/inbox.js", "static/js/chat-list.js", "static/js/sidebar-drafts.js"], {
      body: `<input id="chatSearch"><div id="bookmarksContainer">${ids.map(id =>
        `<div class="bookmark" data-id="${id}"><p role="button">${id}</p></div>`).join("")}</div>`,
      before(win) {
        win.Date.now = () => NOW;
        win.bookmarksData = ids.map(id => ({ id, timestamp: ago(5),
          ...(id === "snoozed" ? { snooze_until: NOW + DAY, snooze_version: 1 } : {}),
          ...(id === "unread" ? { news: "done", news_turn: "turn", gist: "Unread answer" } : {}) }));
        win.App = {
          composerDrafts: { marked: () => new Set([...ids, "missing"]) },
          bookmarkUi: { canWrite: id => id !== "gone" },
          connect: { isTemporary: id => id === "temporary" },
        };
      },
    });
    const row = id => document.querySelector(`.bookmark[data-id="${id}"]`);
    row("undo").classList.add("is-undo-pending");
    row("hidden").hidden = true;
    row("filtered").style.display = "none";
    row("deleting").classList.add("is-deleting");
    row("away").classList.add("is-away");
    window.App.inbox.setAccess("account", true);
    expect(row("old").classList.contains("is-folded")).toBe(true);
    expect(row("unread").dataset.inbox).toBe("you");
    expect(row("unread").querySelector(".inbox-words").textContent).toBe("Unread answer");
    expect([...document.querySelectorAll("#chatDrafts button")].map(node => node.textContent).sort()).toEqual(["old", "unread"]);
    expect(document.querySelectorAll(".bookmark[data-draft]")).toHaveLength(2);
    expect(row("snoozed").classList.contains("is-folded")).toBe(true);
    window.Date.now = () => NOW + DAY;
    window.App.chatList.sync();
    expect(row("snoozed").dataset.inbox).toBe("you");
    expect(row("snoozed").dataset.draft).toBe("Draft");
    expect(document.querySelector("#chatDrafts [data-draft-key=snoozed]").textContent).toBe("snoozed");
    expect(window.App.inbox.news().map(item => item.id)).toEqual(["unread"]);
    let opened = 0;
    row("old").querySelector("p").onclick = () => opened++;
    const shortcut = document.querySelector("[data-draft-key=old]");
    shortcut.click();
    expect(opened).toBe(1);
    row("old").hidden = true;
    shortcut.click();
    expect(opened).toBe(1);
    document.getElementById("chatSearch").value = "unread";
    window.App.chatList.sync();
    expect(document.getElementById("chatDrafts")).toBeNull();
    expect(row("old").hasAttribute("data-draft")).toBe(false);
    expect(row("unread").dataset.inbox).toBe("found");
    expect(window.App.inbox.news().map(item => item.id)).toEqual(["unread"]);
  });
});
