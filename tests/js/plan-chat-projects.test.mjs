/**
 * Chats on the user's own computer in the projects of consens
 * (chat-projects.js with chat-list.js and connect-chats.js): consens keeps
 * their bare id and nothing else, they stand in their project whether the
 * computer is there or not, and what waits or runs stands above it.
 */
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MOVE = "p_aaaaaaaaaaaa", TAX = "p_bbbbbbbbbbbb", MAC = "a1b2c3d4e5f60718", PC = "0123456789abcdef";
const LEASE = "a".repeat(32), TRIP = "b".repeat(32), OLD = "c".repeat(32);
const NOW = new Date(2026, 11, 20, 15, 0).getTime();
const on = (chat, device = MAC) => `pc_${device}_${chat}`;
const ago = days => new Date(NOW - days * 864e5).toISOString();
const PROJECTS = [{ id: MOVE, name: "Move" }, { id: TAX, name: "Tax" }];
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function boot({ chats = [on(LEASE), on(TRIP)], placed = {}, open = [MOVE], tasks = {}, pages = [], status = {} } = {}) {
  const state = { requests: [], tasks, popups: [], lists: pages.slice(), devices: [{ id: MAC, name: "Mac", online: true }], tell: null };
  const { window, document } = loadScripts(["static/js/chat-list.js", "static/js/chat-projects.js", "static/js/connect-archive.js",
    "static/js/connect-chats.js", "static/js/chat-select.js"], {
    body: `<input id="chatSearch"><div class="sidebar active"><div id="bookmarksContainer"></div></div>`,
    before(win) {
      win.Date.now = () => NOW;
      win.localStorage.setItem("projects_open", JSON.stringify(open));
      win.bookmarksData = [];
      win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      const parse = id => { const found = /^pc_([0-9a-f]{16})_([0-9a-f]{32})$/.exec(id || ""); return found && { device: found[1], chat: found[2] }; };
      win.App = {
        showPopup: words => state.popups.push(words), authState: { generation: 1 },
        undoNotice: { show: vi.fn(options => { state.undo = options.onAction; return { settle() {}, focusAction() {} }; }) },
        connect: { chat: parse, author: () => "claude", setAuthor() {}, PROVIDERS: { claude: { family: "Claude", name: "Claude" } }, isTemporary: () => false,
          status: () => "ready", devices: () => state.devices, allowed: () => ["claude"], subscribe: listener => { state.tell = listener; },
          chatPage: vi.fn(async () => state.lists.shift() || { bookmarks: [], has_more: false }) },
        createModelMark: () => win.document.createElement("i"),
        connectTasks: { connected: () => true, groupOf: id => state.tasks[id] || "", get: () => null, dress() {} },
        bookmarkUi: { addListRows(items) {
          for (const item of items) {
            // As firebase.js bookmarkMeta reads a chat of a computer.
            const meta = { ...item, project_id: parse(item.id) ? win.App.chatProjects.placeOf(item.id) : item.project_id ?? null };
            const at = win.bookmarksData.findIndex(known => known.id === item.id);
            if (at >= 0) { win.bookmarksData[at] = meta; continue; }
            win.bookmarksData.push(meta);
            win.document.getElementById("bookmarksContainer").insertAdjacentHTML("beforeend",
              `<div class="bookmark" data-id="${item.id}"><p role="button">${item.id}</p><button class="bookmark-menu-button"></button></div>`);
          }
        } },
      };
      win.fetch = vi.fn(async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : null;
        if (options.method !== "GET") state.requests.push([options.method, path, body]);
        const answer = status[path] || 200;
        return { ok: answer === 200, status: answer, json: async () => (answer === 200 ? { status: "success", bookmarks: [], project: { id: TAX, name: "Tax" } }
          : answer === 404 ? { error: "Project not found", code: "project_not_found" } : { error: "Your projects are full." }) };
      });
    },
  });
  if (document.readyState === "loading") await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  const { App } = window;
  App.bookmarkUi.addListRows(chats.map((id, index) => ({ id, title: id, timestamp: ago(index) })));
  await App.chatProjects.adopt(PROJECTS, { placed });
  App.chatList.sync();
  await settle();
  const layout = () => [...document.getElementById("bookmarksContainer").children]
    .filter(node => !node.hidden && !node.classList.contains("is-folded"))
    .map(node => node.querySelector(".chat-project-name")?.textContent
      ? `[${node.querySelector(".chat-project-name").textContent}]` : node.dataset.id?.slice(-1) || node.textContent);
  return { window, document, App, state, layout };
}

describe("a computer's chat in a project", () => {
  it("stands there by its id alone, on whichever computer, and moves out again", async () => {
    const { App, state, layout } = await boot({ chats: [on(LEASE), on(TRIP, PC)], placed: { [LEASE]: MOVE } });
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "a", "Yesterday", "b"]);
    await App.chatProjects.move(on(TRIP, PC), MOVE);
    expect(state.requests).toEqual([["POST", "/projects/plan-chats", { chats: [TRIP], project_id: MOVE }]]);
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "a", "b"]);
    expect(App.chatProjects.placed()).toEqual({ [LEASE]: MOVE, [TRIP]: MOVE });
    state.undo();
    await settle();
    expect(state.requests.at(-1)).toEqual(["POST", "/projects/plan-chats", { chats: [TRIP], project_id: null }]);
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "a", "Yesterday", "b"]);
  });

  it("follows a move made on another device, and one this page is making comes first", async () => {
    const { App, state, layout, window } = await boot();
    App.chatProjects.placedElsewhere(LEASE, MOVE);
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "a", "Yesterday", "b"]);
    App.chatProjects.placedElsewhere(LEASE, null);
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "New chat", "Today", "a", "Yesterday", "b"]);
    const moving = App.chatProjects.move(on(TRIP), MOVE);
    App.chatProjects.placedElsewhere(TRIP, TAX);
    await moving;
    expect(App.chatProjects.placed()).toEqual({ [TRIP]: MOVE });
    // After a deploy the page compares its whole list once.
    App.chatProjects.renew(PROJECTS, { placed: { [LEASE]: MOVE } });
    App.chatList.sync();
    expect(window.bookmarksData.map(item => item.project_id)).toEqual([MOVE, null]);
    expect(state.requests).toHaveLength(1);
  });

  it("goes back when consens refuses the move, with the reason it gave", async () => {
    const { App, state, layout } = await boot({ status: { "/projects/plan-chats": 409 } });
    expect(await App.chatProjects.move(on(LEASE), MOVE)).toBe(false);
    expect(state.popups).toEqual(["Your projects are full."]);
    expect(App.chatProjects.placed()).toEqual({});
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "New chat", "Today", "a", "Yesterday", "b"]);
  });

  it("keeps its marks there, and stands above every project while it waits or runs", async () => {
    const { App, state, layout, document } = await boot({ placed: { [LEASE]: TAX, [TRIP]: TAX }, open: [], tasks: { [on(LEASE)]: "you", [on(TRIP)]: "running" } });
    expect(layout()).toEqual(["Waiting for you", "a", "Projects", "[Tax]", "[Move]", "Running", "b"]);
    state.tasks = {};
    App.chatList.sync();
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]"]);
    expect(document.querySelectorAll(".in-project > .plan-chat-mark")).toHaveLength(2);
    state.devices[0].online = false;
    App.chatList.sync();
    expect(document.querySelectorAll(".in-project.is-away")).toHaveLength(2);
  });

  it("leaves with its project, and comes back when the project could not be deleted", async () => {
    const gone = await boot({ placed: { [LEASE]: TAX, [TRIP]: MOVE }, status: { [`/projects/${TAX}`]: 500 } });
    gone.App.undoNotice = null;
    gone.document.querySelector(`[data-project-id="${TAX}"] .bookmark-menu-button`).click();
    gone.document.querySelector('.bookmark-menu-item[data-action="delete"]').click();
    expect(gone.App.chatProjects.placed()).toEqual({ [TRIP]: MOVE });
    await settle();
    await settle();
    expect(gone.App.chatProjects.placed()).toEqual({ [TRIP]: MOVE, [LEASE]: TAX });
  });

  it("is looked for further down in its computer's list once its project opens", async () => {
    const page = (chats, more) => ({ bookmarks: chats.map((chat, index) => ({ id: on(chat), title: chat, timestamp: ago(9 + index) })), has_more: more, next_cursor: more ? "x" : null });
    const { App, state, layout } = await boot({ placed: { [OLD]: TAX, ["d".repeat(32)]: TAX }, open: [],
      pages: [page([LEASE], true), page([TRIP], true), page([OLD], true), page([], false)] });
    state.tell();
    await settle();
    expect(App.connect.chatPage).toHaveBeenCalledTimes(1);
    App.chatProjects.arm(TAX);
    for (let turn = 0; turn < 8; turn += 1) await settle();
    expect(App.connect.chatPage).toHaveBeenCalledTimes(4);
    expect(layout().slice(0, 3)).toEqual(["Projects", "[Tax]", "c"]);
    // One no connected computer has is not looked for again.
    await App.connectChats.bring();
    expect(App.connect.chatPage).toHaveBeenCalledTimes(4);
  });

  it("joins when it begins, holds against a list that was on its way, and is forgotten once deleted", async () => {
    const { App, state } = await boot({ chats: [] });
    const joined = App.chatProjects.join(on(LEASE), MOVE);
    App.chatProjects.adopt(PROJECTS, { placed: {} });
    expect(App.chatProjects.placeOf(on(LEASE))).toBe(MOVE);
    await joined;
    expect(state.requests).toEqual([["POST", "/projects/plan-chats", { chats: [LEASE], project_id: MOVE }]]);
    App.chatProjects.left(on(LEASE));
    App.chatProjects.left(on(TRIP));
    await settle();
    expect(state.requests.slice(1)).toEqual([["POST", "/projects/plan-chats", { chats: [LEASE], project_id: null }]]);
    await App.chatProjects.join(on(LEASE), "p_gone00000000");
    expect(state.requests).toHaveLength(2);
  });
});

describe("a project with many chats", () => {
  it("shows the newest five and the rest on a click", async () => {
    const ids = Array.from({ length: 9 }, (_, index) => on(String(index).repeat(32)));
    const { document, layout } = await boot({ chats: ids, placed: Object.fromEntries(ids.map(id => [id.slice(-32), MOVE])) });
    expect(layout()).toEqual(["Projects", "[Tax]", "[Move]", "0", "1", "2", "3", "4", "Show all 9 chats"]);
    document.querySelector(".chat-project-more").click();
    expect(layout()).toHaveLength(12);
  });
});
