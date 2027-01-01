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
  it.each([["on a wide screen once the list was scrolled", 1440, true, 40], ["not before", 1440, false, 0], ["not in a tablet's drawer", 900, false, 40]])(
    "brings the next page as the list ends: %s", (_, width, expected, scrolled) => {
      let seen;
      const { window, document } = loadScripts(["static/js/chat-list.js"], {
        body: '<div class="sidebar"><div class="sidebar-content"><div id="bookmarksContainer"><div class="bookmark" data-id="a"><p>a</p></div><button id="bookmarksLoadMore"></button></div></div></div>',
        before(win) {
          win.bookmarksData = [{ id: "a", timestamp: ago(0) }];
          win.matchMedia = query => ({ matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1] || 0), addEventListener() {} });
          win.IntersectionObserver = class { constructor(call) { seen = call; } observe() {} disconnect() {} };
        },
      });
      document.dispatchEvent(new window.Event("DOMContentLoaded"));
      let asked = 0;
      document.getElementById("bookmarksLoadMore").addEventListener("click", () => { asked++; });
      document.querySelector(".sidebar-content").scrollTop = scrolled;
      seen?.([{ isIntersecting: true }]);
      expect(asked > 0).toBe(expected);
    });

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

  it("keeps the first menu tap when a long press ends without a synthetic click", async () => {
    const { window, document } = await boot([{ id: "chat", timestamp: ago(0) }]);
    const row = document.querySelector(".bookmark");
    const menu = document.createElement("button"), move = document.createElement("button");
    menu.className = "bookmark-menu-button";
    row.append(menu);
    document.body.append(move);
    let hold, opened = 0, moved = 0;
    window.setTimeout = callback => { hold = callback; return 1; };
    menu.onclick = () => opened++;
    move.onclick = () => moved++;
    const touch = (target, type) => target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }),
      { pointerType: "touch", isPrimary: true, pointerId: 1 }));
    for (const synthetic of [false, true]) {
      touch(row, "pointerdown");
      hold();
      touch(row, "pointerup");
      if (synthetic) move.click();
      expect(moved).toBe(opened - 1);
      touch(move, "pointerdown");
      touch(move, "pointerup");
      move.click();
      expect(moved).toBe(opened);
    }
    expect(moved).toBe(2);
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
// connect-folders.js, said on each chat (chat-about.js), looked into like them
// (docs/connect.md "Ordner sind Projekte").
describe("folders on the user's computers", () => {
  const MAC = "a".repeat(16), PC = "b".repeat(16);
  const plan = (number, device = MAC) => `pc_${device}_${number}`;
  const WEB = "1".repeat(12), NOTES = "2".repeat(12);

  async function shelf(chats, { inbox = false, projects = {}, sent = {}, called = {}, places = {}, rows, account = [], placed = {}, stored = {} } = {}) {
    const state = { projects, picked: [], along: [], inside: [], models: [], pick: `x#${MAC}`, sent };
    const { window, document } = loadScripts([...(inbox ? ["static/js/chat-snooze.js", "static/js/run-clock.js", "static/js/inbox.js"] : []), "static/js/sidebar-order.js", "static/js/chat-projects.js", "static/js/sidebar-pins.js", "static/js/connect-folders.js", "static/js/chat-list.js", "static/js/chat-about.js"], {
      body: `<button id="newRunButton"></button><button id="sidebarProjects"><span class="sidebar-tasks-sign"></span></button><ul id="sidebarPins" hidden></ul><input id="chatSearch"><div id="bookmarksContainer">${(rows || chats.map(({ id }) => id))
        .map((id) => `<div class="bookmark" data-id="${id}"><p>${id}</p></div>`).join("")}</div>`,
      before(win) {
        win.bookmarksData = chats;
        win.Date.now = () => NOW;
        for (const [key, value] of Object.entries(stored)) win.localStorage.setItem(key, JSON.stringify(value));
        win.App = {
          t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), motion: { reduced: () => true },
          connect: { chat: (id) => { const [, device, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device, chat: own } : null; },
            project: (id) => state.projects[id] || null, deviceName: (id) => (id === MAC ? "Mac" : "PC"), devices: () => state.devices || [],
            entry: (id) => ({ device_id: String(id).split("#")[1] }), firstReady: (plans, device) => ({ model_id: "m", device_id: device }) },
          connectAccess: { of: (id) => ({ folders: Object.entries(called).map(([key, name]) => ({ id: key, name, place: places[key] })) }), next: () => state.next, choose: (...given) => { state.picked.push(given); state.next = { device: given[2], id: given[1].id, access: "folder" }; }, along: (chat) => state.along.push(chat), blank: () => state.along.push("nowhere"), inside: (device, folder) => state.inside.push([device, folder]) },
          connectTasks: { sentAt: (id) => state.sent[id] || 0 },
          agentChat: { pick: () => state.pick, choosePlan: (model) => state.models.push(model.device_id) },
        };
      },
    });
    if (document.readyState === "loading") await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    if (inbox) window.App.inbox.setAccess("account", true);
    window.App.chatProjects.adopt(account, { placed });
    window.App.chatList.sync();
    const seen = () => Array.from(document.getElementById("bookmarksContainer").children)
      .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
      .map((node) => node.dataset.id || node.querySelector("h3")?.textContent || node.textContent);
    const { chatProjects } = window.App;
    // All projects there are, the last used first, as their page has them (projects-page.js).
    const names = () => chatProjects.all().sort((one, other) => chatProjects.usedAt(other.id) - chatProjects.usedAt(one.id))
      .map(({ name, hint }) => [name, hint].filter(Boolean).join(" · "));
    const standsIn = () => Object.fromEntries([...document.querySelectorAll(".bookmark")].map((row) => [row.dataset.id, row.querySelector(".chat-place").textContent]));
    return { window, document, state, seen, names, places: standsIn, chatProjects };
  }
  const inFolder = (id, name, access = "folder") => ({ access, id, name });

  it("says on every chat its folder or project, and has no row for the chats of a project", async () => {
    const { seen, names, places } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: ago(1), coordinates: true }, { id: plan(3), timestamp: ago(1), task: { by: plan(2) } }, { id: plan(4), timestamp: ago(1.1) }, { id: "c", timestamp: ago(0) }, { id: "p", timestamp: ago(2), project_id: "one" }],
      { projects: { [plan(1)]: inFolder("", "", "own"), [plan(2)]: inFolder(WEB, "website"), [plan(3)]: inFolder(WEB, "website"), [plan(4)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }, { id: "two", name: "Neu", created_at: ago(0) }] });
    // A chat that only works in the same folder is none of the project.
    expect(seen()).toEqual(["Today", plan(1), "c", "Yesterday", plan(4)]);
    expect(places()).toEqual({ [plan(1)]: "", [plan(2)]: "website", [plan(3)]: "website", [plan(4)]: "website", c: "", p: "Umzug" });
    expect(names()).toEqual(["Neu", "website", "Umzug"]);
  });

  it("says at the entry Projects what goes on in one, whatever its tasks do beside each other", async () => {
    const chats = [{ id: plan(1), timestamp: NOW, coordinates: true }, { id: plan(2), timestamp: NOW - 1000, task: { by: plan(1) } }, { id: plan(3), timestamp: NOW - 2000, task: { by: plan(1) } }, { id: "c", timestamp: NOW - 500 }];
    const { window, document, state, seen } = await shelf(chats, { projects: Object.fromEntries([1, 2, 3].map((n) => [plan(n), inFolder(WEB, "shop")])), inbox: true });
    const stands = {}, { chatAbout, chatList } = window.App;
    window.App.chatAbout = { ...chatAbout, standing: (row) => ({ state: stands[row.dataset.id] || "" }) };
    const said = () => {
      chatList.sync();
      expect(seen()).toEqual(["Today", "c"]);
      const sign = document.querySelector("#sidebarProjects > .sidebar-tasks-sign");
      return [window.App.chatProjects.stateOf(window.App.chatProjects.all()[0].id), sign.classList.contains("spinner") ? "ring" : sign.classList.contains("is-waiting") ? "dot" : ""];
    };
    Object.assign(stands, { [plan(2)]: "running", [plan(3)]: "queued" });
    expect(said()).toEqual(["works", "ring"]);
    stands[plan(2)] = "later";
    // Where nothing works no sign turns.
    expect(said()).toEqual(["waits", ""]);
    stands[plan(3)] = "";
    expect(said()).toEqual(["waits", ""]);
    // Another plan takes it over at once.
    window.App.connectTasks.line = () => "";
    window.App.connectTasks.get = (id) => (id === plan(2) ? { balance: "moves" } : null);
    expect(said()).toEqual(["works", "ring"]);
    // Nobody knows what became of it on a computer that went away.
    stands[plan(2)] = "running";
    state.devices = [{ id: MAC, online: false }];
    expect(said()).toEqual(["waits", ""]);
    state.devices = [];
    Object.assign(stands, { [plan(2)]: "running", [plan(3)]: "running" });
    expect(said()).toEqual(["works", "ring"]);
    // The project chat waits for them.
    stands[plan(1)] = "running";
    expect(said()).toEqual(["works", "ring"]);
    stands[plan(1)] = "";
    stands[plan(3)] = "asking";
    expect(said()).toEqual(["needs", "dot"]);
    Object.assign(stands, { [plan(2)]: "", [plan(3)]: "" });
    expect(said()).toEqual(["", ""]);
    // A search is for the chats themselves.
    const search = document.getElementById("chatSearch");
    search.value = "pc_";
    chatList.sync();
    expect(seen()).toContain(plan(2));
    window.close();
  });

  // docs/connect.md "Koordinierender Chat".
  it("has one entry for a project chat and what it gave to others, whose tasks stay in the project and in a search", async () => {
    const lead = plan(1), chats = [{ id: lead, timestamp: NOW }, { id: plan(2), title: "Zwei", timestamp: NOW - 1000, task: { by: lead } }, { id: plan(3), timestamp: NOW - 2000, task: { by: lead, taken: true } }, { id: plan(4), timestamp: NOW - 3000, task: { by: plan(9) } }];
    const { window, document, seen } = await shelf(chats, { projects: Object.fromEntries(chats.map((chat) => [chat.id, inFolder(WEB, "web")])), inbox: true });
    window.App.connectTasks.partOf = (meta) => (meta?.task && !meta.task.taken ? meta.task.by : "");
    const { sync } = window.App.chatList, row = (id) => document.querySelector(`[data-id="${id}"]`);
    sync();
    // One the person took over has its own place, and so has one whose project chat is not in the list.
    expect(seen()).toEqual(["Today", lead, plan(3), plan(4)]);
    // Opened from there, it is the entry of the project chat that is marked.
    row(plan(2)).classList.add("is-active");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row(lead).classList.contains("is-around")).toBe(true);
    row(plan(2)).classList.remove("is-active");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row(lead).classList.contains("is-around")).toBe(false);
    // All chats leave it out as well, and a search there finds it.
    expect(window.App.inbox.chats().map((chat) => chat.id)).toEqual([lead, plan(3), plan(4)]);
    expect(window.App.inbox.matching("zwei").map((chat) => chat.id)).toEqual([plan(2)]);
    const search = document.getElementById("chatSearch");
    search.value = "x";
    sync();
    expect(seen()).toContain(plan(2));
    search.value = "";
    sync();
    expect(seen()).not.toContain(plan(2));
    // Without the project chat nothing stands for it any more.
    row(lead).remove();
    sync();
    expect(seen()).toContain(plan(2));
    window.close();
  });

  it("offers no more chats under a list with only a few open ones, unless loading them failed", async () => {
    const chats = [{ id: "a", timestamp: NOW, news: "done" }, ...Array.from({ length: 8 }, (_, index) => ({ id: `b${index}`, timestamp: NOW - index }))];
    const { window, document } = await shelf(chats, { inbox: true });
    const [more, own] = ["bookmarksLoadMore", "planChatsLoadMore"].map((id) => Object.assign(document.createElement("button"), { id }));
    document.getElementById("bookmarksContainer").append(more);
    window.App.connectChats = { isAway: () => false, dress: () => false, moreButton: () => own, awayNote() {}, keep() {} };
    window.App.chatList.sync();
    expect([more.hidden, own.isConnected]).toEqual([false, true]);
    document.querySelector('[data-id="b0"]').remove();
    window.App.chatList.sync();
    expect([more.hidden, own.isConnected]).toEqual([true, false]);
    more.dataset.retry = "";
    window.App.chatList.sync();
    expect(more.hidden).toBe(false);
    window.close();
  });

  // Computer chats have no reminder menu. A hidden row must stay hidden even with synthetic metadata.
  it("does not uncover a snoozed chat of a folder", async () => {
    const chats = [{ id: plan(1), timestamp: NOW, snooze_until: NOW + DAY, snooze_version: 1 }, { id: plan(2), timestamp: NOW - 1000 }];
    const projects = Object.fromEntries(chats.map(chat => [chat.id, inFolder(WEB, "web")]));
    const { window, seen } = await shelf(chats, { projects, inbox: true });
    expect(window.App.chatSnooze.sleeping(plan(1))).toBe(true);
    expect(seen()).toContain(plan(2));
    expect(seen()).not.toContain(plan(1));
    const search = window.document.getElementById("chatSearch");
    search.value = plan(1);
    window.App.chatList.sync();
    expect(seen()).toContain(plan(1));
    search.value = "";
    window.App.chatList.sync();
    expect(seen()).not.toContain(plan(1));
    window.close();
    });

  it("puts a chat where the person laid it, and gives it back to its folder", async () => {
    const { places, window } = await shelf([{ id: plan(1), timestamp: ago(0) }, { id: plan(2), timestamp: NOW - 1000 }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(2)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }], placed: { 1: "one" } });
    expect(places()).toEqual({ [plan(1)]: "Umzug", [plan(2)]: "website" });
    window.bookmarksData[0].project_id = null;
    window.App.chatList.sync();
    expect(places()).toEqual({ [plan(1)]: "website", [plan(2)]: "website" });
  });

  it("keeps the order per account, with new chats in their chronological slot and searches read-only", async () => {
    const { window, seen, document } = await shelf([{ id: "a", timestamp: NOW - 2000 }, { id: "b", timestamp: NOW - 3000 }]);
    window.auth = { currentUser: { uid: "first" } };
    window.App.chatList.sync();
    const up = selector => document.querySelector(selector).dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, shiftKey: true, bubbles: true }));
    up('[data-id="b"]');
    expect(seen()).toEqual(["Today", "b", "a"]);
    // Alt alone opens the chat above or below and moves nothing.
    const alone = new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true });
    document.querySelector('[data-id="b"]').dispatchEvent(alone);
    expect(alone.defaultPrevented).toBe(false);
    expect(seen()).toEqual(["Today", "b", "a"]);
    document.getElementById("chatSearch").value = "query";
    up('[data-id="a"]');
    document.getElementById("chatSearch").value = "";
    window.bookmarksData.push({ id: "new", timestamp: NOW });
    document.getElementById("bookmarksContainer").insertAdjacentHTML("beforeend", '<div class="bookmark" data-id="new"><p></p></div>');
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "new", "b", "a"]);
    window.auth.currentUser.uid = "second";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "new", "a", "b"]);
    window.auth.currentUser.uid = "first";
    window.App.chatList.sync();
    expect(seen()).toEqual(["Today", "new", "b", "a"]);
  });

  it("a new chat of a project begins like its last one on a computer", async () => {
    const { window, state } = await shelf([{ id: "c", timestamp: ago(0), project_id: "one" }, { id: plan(1), timestamp: ago(2) }, { id: plan(2), timestamp: ago(1) }],
      { account: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], placed: { 1: "one", 2: "one" } });
    window.App.chatProjects.newChat("one");
    // Without one it begins in no folder, not in the one picked last.
    window.App.chatProjects.newChat("two");
    expect(state.along.filter(Boolean)).toEqual([plan(2), "nowhere"]);
  });

  describe("a new message", () => {
    const at = (seconds) => NOW - 60_000 - seconds * 1000;
    // Sent on another page (connect-tasks.js) or by a run of this one (run-view.js): both say when.
    const ways = [["elsewhere", ({ state }, id, time) => { state.sent[id] = time; }],
      ["here", ({ document }, id, time) => { document.querySelector(`.bookmark[data-id="${id}"]`).dataset.sentAt = String(time); }]];

    it.each(ways)("raises its chat once, or none for a chat of a project, and the end of its answer moves nothing (%s)", async (_, send) => {
      const made = await shelf([{ id: "plain", timestamp: at(0) }, { id: plan(1), timestamp: at(1) }, { id: "p1", timestamp: at(3), project_id: "one" }, { id: "old", timestamp: ago(3), project_id: "one" }],
        { projects: { [plan(1)]: inFolder(WEB, "website") }, account: [{ id: "one", name: "Umzug" }] });
      const { window, state, seen } = made;
      expect(seen()).toEqual(["Today", "plain", plan(1)]);
      send(made, plan(1), NOW - 3000);
      send(made, "old", NOW - 2000);
      window.App.chatList.sync();
      const raised = ["Today", plan(1), "plain"];
      expect(seen()).toEqual(raised);
      // Over, and saved with the time of its end.
      state.sent = {};
      window.bookmarksData.forEach((meta) => { if ([plan(1), "old"].includes(meta.id)) meta.timestamp = NOW; });
      window.App.chatList.sync();
      expect(seen()).toEqual(raised);
    });

    it("says the folder a chat got at once, and moves no chat for it", async () => {
      const { window, state, seen, places } = await shelf([{ id: plan(1), timestamp: at(1) }, { id: "b", timestamp: at(2) }]);
      state.projects = { [plan(1)]: inFolder(WEB, "website") };
      window.App.chatList.sync();
      expect(seen()).toEqual(["Today", plan(1), "b"]);
      expect(places()).toEqual({ [plan(1)]: "website", b: "" });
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

  it("tells folders of the same name apart, and only those, and follows a new name", async () => {
    const TWIN = "3".repeat(12);
    const chats = [plan(1), plan(1, PC), plan(3), plan(4), plan(5)].map((id, index) => ({ id, timestamp: ago(index + 1), coordinates: true }));
    const { names } = await shelf(chats, { called: { [NOTES]: "ideen", [WEB]: "website", [TWIN]: "ideen" }, places: { [NOTES]: "Projekte", [TWIN]: "Alt" }, account: [{ id: "one", name: "Laden", created_at: ago(9) }],
      projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(WEB, "website"), [plan(3)]: inFolder(NOTES, "notizen"), [plan(4)]: inFolder(TWIN, "ideen"), [plan(5)]: inFolder("4".repeat(12), "Laden") } });
    expect(names()).toEqual(["website · Mac", "website · PC", "ideen · Projekte", "ideen · Alt", "Laden · Mac", "Laden"]);
  });

  it("goes out of the projects until a chat begins in it, and its chats stay", async () => {
    const { window, document, seen, places, names, chatProjects } = await shelf([{ id: plan(1), timestamp: ago(0), coordinates: true }, { id: plan(2), timestamp: ago(3), task: { by: plan(1) } }],
      { projects: Object.fromEntries([1, 2, 3].map((n) => [plan(n), inFolder(WEB, "site")])), account: [{ id: "one", name: "One" }] });
    let undo;
    window.App.undoNotice = { show: (options) => { undo = options.onAction; return null; } };
    const KEY = `${MAC}/${WEB}`;
    chatProjects.takeOut(KEY);
    expect(names()).toEqual(["One"]);
    // Each chat still says where it works.
    expect(seen()).toEqual(["Today", plan(1), "Previous 7 days", plan(2)]);
    expect(places()[plan(1)]).toBe("site");
    undo();
    expect(names()).toEqual(["site", "One"]);
    chatProjects.takeOut(KEY);
    // An answer in one of its chats is no new chat.
    document.querySelector(`[data-id="${plan(1)}"]`).dataset.sentAt = String(NOW + 1000);
    window.App.chatList.sync();
    expect(names()).toEqual(["One"]);
    window.bookmarksData.push({ id: plan(3), timestamp: NOW + 2000, task: { by: plan(1) } });
    const row = document.createElement("div");
    row.className = "bookmark";
    row.append(document.createElement("p"));
    Object.assign(row.dataset, { id: plan(3), listTime: String(NOW + 2000) });
    document.getElementById("bookmarksContainer").append(row);
    window.App.chatList.sync();
    expect(names()).toEqual(["site", "One"]);
  });

  it("pins a project of a folder in this browser alone, and hides and brings it back with its pin", async () => {
    const KEY = `${MAC}/${WEB}`, STORE = "consensio.pinnedFolders.v1";
    const chats = [{ id: plan(1), timestamp: NOW, coordinates: true }], projects = { [plan(1)]: inFolder(WEB, "site") };
    const { window, document, chatProjects } = await shelf(chats, { projects, account: [{ id: "one", name: "One", pinned_at: ago(1) }] });
    const pins = (at = document) => [...at.querySelectorAll(".sidebar-pin-name")].map(name => name.textContent);
    let asked = 0;
    window.fetch = async () => { asked += 1; };
    await chatProjects.pin(KEY, true);
    expect([pins(), chatProjects.pinned(KEY), asked]).toEqual([["One", "site"], true, 0]);
    const stored = { [STORE]: JSON.parse(window.localStorage.getItem(STORE)) };
    expect(Object.keys(stored[STORE])).toEqual([KEY]);
    let undo;
    window.App.undoNotice = { show: (options) => { undo = options.onAction; return null; } };
    chatProjects.takeOut(KEY);
    expect(pins()).toEqual(["One"]);
    undo();
    expect(pins()).toEqual(["One", "site"]);
    // The next visit has it, and another tab hears of it.
    const later = await shelf(chats, { projects, stored });
    expect(pins(later.document)).toEqual(["site"]);
    later.window.localStorage.removeItem(STORE);
    later.window.dispatchEvent(new later.window.StorageEvent("storage", { key: STORE }));
    expect(pins(later.document)).toEqual([]);
    window.App.connectFolders.clear();
    expect(window.localStorage.getItem(STORE)).toBeNull();
  });

  it("holds a chat from its first frame that begins in a folder", async () => {
    const { document, window, places } = await shelf([{ id: "b", timestamp: ago(0) }]);
    const row = document.createElement("div");
    row.append(document.createElement("p"));
    row.className = "bookmark run-entry";
    Object.assign(row.dataset, { id: "run", planDevice: MAC, folderId: WEB, folderName: "website", sentAt: String(NOW) });
    document.getElementById("bookmarksContainer").prepend(row);
    window.App.chatList.sync();
    expect(places().run).toBe("website");
    // The computer assigns an id before it accepts the first message's folder.
    row.dataset.id = plan(1);
    window.App.connectAccess.beginning = id => id === plan(1);
    window.App.chatList.sync();
    expect(places()[plan(1)]).toBe("website");
    window.App.connectAccess.beginning = () => false;
    window.App.chatList.sync();
    expect(places()[plan(1)]).toBe("");
  });

  it("starts a chat there, with a model of that computer", async () => {
    const { chatProjects, state, document } = await shelf([{ id: plan(1), timestamp: ago(0), coordinates: true }, { id: plan(1, PC), timestamp: ago(1), coordinates: true }],
      { projects: { [plan(1)]: inFolder(WEB, "website"), [plan(1, PC)]: inFolder(NOTES, "notizen") } });
    let started = 0;
    document.getElementById("newRunButton").addEventListener("click", () => { started += 1; });
    const web = `${MAC}/${WEB}`, notes = `${PC}/${NOTES}`;
    chatProjects.newChat(web);
    // The place is the project's, so nothing offers another one until a chat is open or begins elsewhere.
    expect(chatProjects.fixes()).toBe(true);
    expect([started, state.models, state.picked]).toEqual([1, [], [["folder", { id: WEB, name: "website" }, MAC]]]);
    chatProjects.newChat(notes);
    expect([started, state.models, state.picked[1]]).toEqual([2, [PC], ["folder", { id: NOTES, name: "notizen" }, PC]]);
    // What counts is the pick of the new chat, not that of the one that was open.
    state.pick = `x#${PC}`;
    document.getElementById("newRunButton").addEventListener("click", () => { state.pick = `x#${MAC}`; });
    chatProjects.newChat(notes);
    expect(state.models).toEqual([PC, PC]);
  });

  it("knows the folder of a kept chat until its computer says something else", async () => {
    const { places, state, window } = await shelf([{ id: plan(1), timestamp: ago(0) }]);
    window.App.connectFolders.keep(plan(1), { id: "../etc", name: "x" });
    window.App.chatList.sync();
    expect(places()[plan(1)]).toBe("");
    window.App.connectFolders.keep(plan(1), { id: WEB, name: "website" });
    window.App.chatList.sync();
    expect(places()[plan(1)]).toBe("website");
    state.projects = { [plan(1)]: inFolder("", "", "own") };
    window.App.chatList.sync();
    expect(places()[plan(1)]).toBe("");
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
  it("only links to available chats, including older ones listed by date, without marking them read", async () => {
    const ids = ["old", "unread", "snoozed", "temporary", "undo", "deleting", "hidden", "filtered", "away", "gone"];
    const { window, document } = loadScripts(["static/js/chat-snooze.js", "static/js/run-clock.js", "static/js/inbox.js", "static/js/chat-list.js", "static/js/sidebar-drafts.js"], {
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
    expect(row("old").classList.contains("is-folded")).toBe(false);
    expect(row("unread").dataset.inbox).toBe("you");
    expect(window.App.inbox.standing("unread").gist).toBe("Unread answer");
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
    expect(row("unread").dataset.inbox).toBe("you");
    expect(window.App.inbox.news().map(item => item.id)).toEqual(["unread"]);
  });
});
