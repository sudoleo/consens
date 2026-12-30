/**
 * Projects beside the chat list (static/js/chat-projects.js with chat-list.js)
 * and the menu of one (project-menu.js).
 *
 * Every chat stands in one list by date and says its project; a chat naming a
 * project the account does not have is an ordinary chat; a move is optimistic
 * and goes back when the server refuses it; a project begins with the first
 * message of its first chat and leaves nothing behind without one.
 */

import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 10, 19, 15, 0).getTime();
const DAY = 864e5;
const ago = (days) => new Date(NOW - days * DAY).toISOString();

async function boot(bookmarks, { projects = [] } = {}) {
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/popover.js", "static/js/project-rows.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/project-menu.js", "static/js/chat-about.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden><span class="sidebar-tasks-sign"></span></button><div class="project-head"><h1 id="projectPageTitle" tabindex="-1">Thesis</h1></div><button id="projectPageMenu"></button><input id="chatSearch" value=""><div id="bookmarksContainer">${bookmarks
      .map((meta) => `<div class="bookmark" data-id="${meta.id}"><p>${meta.id}</p><button class="bookmark-menu-button"></button></div>`)
      .join("")}<button id="bookmarksLoadMore"></button></div>`,
    before(win) {
      win.bookmarksData = bookmarks;
      win.Date.now = () => NOW;
    },
  });
  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  const chatProjects = window.App.chatProjects;
  window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ bookmarks: [] }) }));
  await chatProjects.adopt(projects);
  window.App.chatList.sync();
  return { window, document, chatProjects };
}

// What a reader sees, top to bottom: rows by id, headings and buttons by their words.
function layout(document) {
  return Array.from(document.getElementById("bookmarksContainer").children)
    .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
    .map((node) => node.dataset.id || node.id || node.querySelector(".project-row-name")?.textContent || node.textContent);
}

const PROJECTS = [
  { id: "p_aaaaaaaaaaaa", name: "Thesis" },
  { id: "p_bbbbbbbbbbbb", name: "Move" },
];

const placeOf = (document, id) => document.querySelector(`[data-id="${id}"] .chat-place`).textContent;

const signedIn = (window, answer = async () => ({ ok: true, json: async () => ({ status: "success" }) })) => {
  window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
  window.App.showPopup = vi.fn();
  window.fetch = vi.fn(answer);
};
const asked = window => window.fetch.mock.calls.map(([path, { method, body }]) => [method, path, ...(body ? [JSON.parse(body)] : [])]);

it("says of a chat how it stands itself, not what its tasks ask", async () => {
  const { window, chatProjects } = await boot([{ id: "lead", project_id: "p_aaaaaaaaaaaa", timestamp: ago(0) }, { id: "part", project_id: "p_aaaaaaaaaaaa", timestamp: ago(0), task: { by: "lead" } }], { projects: PROJECTS });
  const asks = { state: "asking", asks: "Still in use?" };
  for (const own of [undefined, { state: "done" }]) {
    window.App.chatAbout = { ...window.App.chatAbout, standing: row => (row.dataset.id === "lead" ? { ...asks, alone: own } : asks) };
    expect([chatProjects.standing("lead").state, chatProjects.standing("part").state]).toEqual([own?.state || "", "asking"]);
  }
});

it("goes from a chat of a project to the chats beside the project's row", async () => {
  const { window, document } = await boot([{ id: "new", timestamp: ago(0) }, { id: "part", project_id: PROJECTS[0].id, timestamp: ago(1) }, { id: "next", timestamp: ago(2) }, { id: "old", timestamp: ago(3) }], { projects: PROJECTS });
  const { chatList } = window.App;
  document.querySelector('.bookmark[data-id="part"]').classList.add("is-active");
  chatList.sync();
  expect(layout(document).filter(name => ["new", "Thesis", "next", "old"].includes(name))).toEqual(["new", "Thesis", "next", "old"]);
  expect([-1, 1].map(step => chatList.neighbour(step)?.dataset.id)).toEqual(["new", "next"]);
});

describe("the menu of a project", () => {
  it("settles only the project row on this device and lets Undo put it back", async () => {
    const project = PROJECTS[0];
    const { window, document, chatProjects } = await boot([{ id: "a", timestamp: NOW, project_id: project.id }], { projects: [project] });
    signedIn(window);
    let notice;
    window.App.toast = info => { notice = info; };
    const row = () => document.querySelector(".project-row");
    const menu = row().querySelector(".project-options");
    expect(menu.getAttribute("aria-label")).toBe("Project options: Thesis");
    expect(menu.closest(".project-row-open")).toBeNull();
    menu.click();
    document.querySelector('[data-action="settle"]').click();
    expect(row()).toBeNull();
    expect(chatProjects.chatsOf(project.id).map(item => item.id)).toEqual(["a"]);
    expect(window.fetch).not.toHaveBeenCalled();
    const key = notice.key;
    expect(notice).toMatchObject({ heading: "Thesis", message: "Off your history, still in Projects" });
    expect(notice.mark.querySelector("svg")).not.toBeNull();
    notice.undo();
    expect(row()).not.toBeNull();
    expect(notice).toMatchObject({ key, message: "Project is back in history." });
  });

  it("restores settled projects for new activity and never transfers the choice to another account", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "a", timestamp: NOW, project_id: id }], { projects: PROJECTS });
    signedIn(window);
    const { projectRows, chatList } = window.App;
    projectRows.setSettled(id, true);
    window.auth.currentUser.uid = "u2";
    chatList.sync();
    expect(document.querySelector(".project-row")).not.toBeNull();
    window.auth.currentUser.uid = "u1";
    chatList.sync();
    expect(document.querySelector(".project-row")).toBeNull();
    document.querySelector('.bookmark[data-id="a"]').dataset.sentAt = String(NOW + 60000);
    chatList.sync();
    expect(document.querySelector(".project-row")).not.toBeNull();
    expect(projectRows.settled(id)).toBe(false);
  });

  it("stays settled after a reload, though its last answer was saved after the message that moved it", async () => {
    const { id } = PROJECTS[0];
    const meta = { id: "a", timestamp: ago(1), project_id: id };
    const first = await boot([meta], { projects: PROJECTS });
    signedIn(first.window);
    first.document.querySelector('.bookmark[data-id="a"]').dataset.sentAt = String(NOW);
    first.window.App.chatList.sync();
    // The answer is saved a while later. Its row keeps the time of the message.
    meta.timestamp = new Date(NOW + 30000).toISOString();
    first.window.App.projectRows.setSettled(id, true);
    expect(first.document.querySelector(".project-row")).toBeNull();
    const kept = Object.entries(first.window.localStorage);
    expect(kept).toHaveLength(1);

    const again = await boot([meta], { projects: PROJECTS });
    kept.forEach(([key, value]) => again.window.localStorage.setItem(key, value));
    signedIn(again.window);
    again.window.App.chatList.sync();
    expect(again.document.querySelector(".project-row")).toBeNull();
    again.document.querySelector('.bookmark[data-id="a"]').dataset.sentAt = String(NOW + 60000);
    again.window.App.chatList.sync();
    expect(again.document.querySelector(".project-row")).not.toBeNull();
  });

  it("keeps a settled project out of the kept list before the sign-in is confirmed", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "a", timestamp: NOW, project_id: id }], { projects: PROJECTS });
    signedIn(window);
    window.App.projectRows.setSettled(id, true);
    // What this browser kept of the account stands there until Firebase has answered (auth-session-state.js).
    window.auth = undefined;
    window.App.authState = { known: false, uid: null, expecting: "u1", generation: 0 };
    window.App.chatList.sync();
    expect(document.querySelector(".project-row")).toBeNull();
    window.App.authState = { known: true, uid: null, expecting: null, generation: 1 };
    window.App.chatList.sync();
    expect(document.querySelector(".project-row")).not.toBeNull();
  });

  it("gives the keyboard back to the button after a choice that opens nothing", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "a", timestamp: NOW, project_id: id }], { projects: PROJECTS });
    signedIn(window);
    const button = document.getElementById("projectPageMenu"), stop = vi.fn();
    window.App.projectRows.setSettled(id, true);
    for (const [action, options] of [["restore", { overview: true }], ["stop", { stop }]]) {
      button.focus();
      window.App.projectMenu.open(button, id, { keyboard: true, ...options });
      document.querySelector(`.bookmark-menu [data-action="${action}"]`).click();
      expect([action, document.activeElement]).toEqual([action, button]);
    }
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does not settle a project after the swipe has outlived the account", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "a", timestamp: NOW, project_id: id }], { projects: PROJECTS });
    signedIn(window);
    const [action] = window.App.projectRows.swipe(document.querySelector(".project-row"));
    expect(action).toMatchObject({ action: "settle", full: true });
    window.auth.currentUser.uid = "u2";
    action.run();
    expect(window.App.projectRows.settled(id)).toBe(false);
    window.auth.currentUser.uid = "u1";
    expect(window.App.projectRows.settled(id)).toBe(false);
  });

  const menuOf = (document, window, id, options) => {
    const button = document.getElementById("projectPageMenu");
    window.App.projectMenu.open(button, id, options);
    return [...document.querySelectorAll(".bookmark-menu-item")];
  };

  it("only offers to settle a project with an entry in history", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "pinned", project_id: id, pinned: true, timestamp: NOW }], { projects: PROJECTS });
    expect(window.App.chatProjects.homeOf("pinned")).toBe(id);
    for (const project of PROJECTS) {
      const actions = menuOf(document, window, project.id, { overview: true });
      expect(actions.map(item => item.dataset.action)).toEqual(["delete"]);
      window.App.chatProjects.menus.close();
    }
  });

  it("holds everything that can be done with one, and what it cannot is not there", async () => {
    const { window, document } = await boot([], { projects: PROJECTS });
    const stop = vi.fn();
    const all = menuOf(document, window, "p_aaaaaaaaaaaa", { chat: true, stop, place: "Mac · Projekte" });
    expect(all.map(item => item.dataset.action)).toEqual(["new", "rename", "instructions", "stop", "delete"]);
    expect([document.querySelector(".bookmark-menu").getAttribute("aria-label"), document.querySelector(".bookmark-menu-note").textContent]).toEqual(["Project options: Thesis", "Mac · Projekte"]);
    all[3].click();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(menuOf(document, window, "p_aaaaaaaaaaaa").map(item => item.dataset.action)).toEqual(["rename", "instructions", "delete"]);
    // The same button closes it.
    expect(menuOf(document, window, "p_aaaaaaaaaaaa")).toEqual([]);
  });

  it("keeps a rename through word selection and cancels on the next Escape", async () => {
    const { window, document } = await boot([], { projects: [PROJECTS[0]] });
    menuOf(document, window, PROJECTS[0].id).find(item => item.dataset.action === "rename").click();
    const field = document.querySelector(".bookmark-rename-input");
    expect(document.activeElement).toBe(field);
    field.value = "仕事";
    expectWordSelection(field);
    expect(pressKey(field, "Escape")).toBe(true);
    expect(field.isConnected).toBe(false);
    expect(window.App.chatProjects.nameOf(PROJECTS[0].id)).toBe("Thesis");
  });

  it("gives it another name at once, and the one before when the server refuses", async () => {
    const { window, document, chatProjects } = await boot([], { projects: [{ ...PROJECTS[0], auto: true }] });
    let answer;
    signedIn(window, () => new Promise(resolve => { answer = resolve; }));
    menuOf(document, window, PROJECTS[0].id).find(item => item.dataset.action === "rename").click();
    const field = document.querySelector(".bookmark-rename-input");
    field.value = "  My   thesis ";
    pressKey(field, "Enter");
    expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("My thesis");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    expect(asked(window)).toEqual([["PATCH", "/projects/p_aaaaaaaaaaaa", { name: "My thesis" }]]);
    answer({ ok: false, status: 500, json: async () => ({}) });
    await vi.waitFor(() => expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Thesis"));
    expect(window.App.showPopup).toHaveBeenCalledTimes(1);
  });
});

describe("a project that begins with a message", () => {
  const title = "Write a birthday song for Lena with three verses";

  it("is there with its first message, is made at the server once, and is called what its chat is called", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async (path, { method, body }) => ({ ok: true, json: async () => ({ project: { id: path.split("/")[2] || JSON.parse(body).id, name: JSON.parse(body || "{}").name || "x", auto: method === "POST" || JSON.parse(body).auto === true } }) }));
    chatProjects.startNew();
    expect([chatProjects.all(), chatProjects.fixes()]).toEqual([[], false]);
    const id = chatProjects.begin(title);
    expect([chatProjects.armed(), chatProjects.about(id).name.length > 0, title.startsWith(chatProjects.about(id).name.replace(/…$/, ""))]).toEqual([id, true, true]);
    // Nothing went out so far: the message has not either.
    expect(window.fetch).not.toHaveBeenCalled();
    expect(await Promise.all([chatProjects.made(id), chatProjects.made(id)])).toEqual([id, id]);
    expect(asked(window)).toHaveLength(1);
    expect(asked(window)[0].slice(0, 2)).toEqual(["POST", "/projects"]);
    expect(asked(window)[0][2]).toMatchObject({ id, auto: true });
  });

  it("is not called after a task that ended before its first chat", async () => {
    const [{ id }] = PROJECTS, chat = (name, days, more) => ({ id: name, project_id: id, title: `Called ${name}`, title_source: "generated", timestamp: ago(days), ...more });
    const { window } = await boot([chat("lead", 0), chat("part", 1, { task: { by: "lead" } })], { projects: [] });
    signedIn(window, async () => ({ ok: true, json: async () => ({ project: { id, name: "Called lead" } }) }));
    await window.App.chatProjects.adopt([{ ...PROJECTS[0], auto: true }]);
    window.App.chatList.sync();
    await vi.waitFor(() => expect(asked(window)).toContainEqual(["PATCH", `/projects/${id}`, { name: "Called lead", auto: true }]));
  });

  it("takes the title while the first answer is still written, and is called New project until then", async () => {
    const chat = "0123456789abcdef0123456789abcdef", own = `pc_mac_${chat}`, words = "ich möchte dass du innovationsforschung für…";
    const { window, chatProjects } = await boot([], { projects: [] });
    window.App.connect = { chat: id => (id === own ? { device: "mac", chat } : null), devices: () => [] };
    const refused = [true];
    signedIn(window, async (path, { method, body }) => (method === "PATCH" && refused.shift()
      ? { ok: false, status: 503, json: async () => ({}) }
      : { ok: true, json: async () => ({ project: { id: PROJECTS[0].id, name: JSON.parse(body || "{}").name || words } }) }));
    await chatProjects.adopt([{ id: PROJECTS[0].id, name: words, auto: true, created_at: new Date(NOW - 5000).toISOString() }]);
    expect([chatProjects.nameOf(PROJECTS[0].id), chatProjects.about(PROJECTS[0].id).name]).toEqual(["New project", "New project"]);
    // Its chat is no entry of the list yet. The first words come back as a title, too, and are none.
    await chatProjects.join(own, PROJECTS[0].id);
    chatProjects.titled(own, "ich möchte dass du innovationsforschung für uns machst", "user");
    expect(asked(window).filter(([method]) => method === "PATCH")).toEqual([]);
    const later = window.setTimeout;
    window.setTimeout = (fn, ms) => later(fn, ms === 5000 ? 0 : ms);
    chatProjects.titled(own, "Innovationsforschung für consens", "generated");
    await vi.waitFor(() => expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Innovationsforschung für consens"));
    expect(asked(window).filter(([method]) => method === "PATCH")).toHaveLength(2);
  });

  it("tells a new chat its name and its newest chats, and nothing where there is only its own beginning", async () => {
    const [{ id, name }] = PROJECTS, chat = "0123456789abcdef0123456789abcdef";
    const chats = Array.from({ length: 6 }, (_, at) => ({ id: at ? `c${at}` : `pc_mac_${chat}`, project_id: id, title: `Chat ${at}`, timestamp: ago(at) }));
    const { window, chatProjects } = await boot(chats, { projects: [PROJECTS[0], { ...PROJECTS[1], auto: true }] });
    window.App.connect = { chat: own => (own === `pc_mac_${chat}` ? { device: "mac", chat } : null), devices: () => [] };
    window.App.connectTasks = { ...window.App.connectTasks, gist: own => (own === `pc_mac_${chat}` ? "Some good ideas." : "") };
    const page = chatProjects.glance(id);
    expect(page.name).toBe(name);
    expect(page.chats).toHaveLength(5);
    expect(page.chats.slice(0, 2)).toEqual([{ title: "Chat 0", chat_id: chat, gist: "Some good ideas." }, { title: "Chat 1" }]);
    expect([chatProjects.glance(PROJECTS[1].id), chatProjects.glance(null)]).toEqual([null, null]);
  });

  it("goes back to the first words when no title comes", async () => {
    const { chatProjects } = await boot([], { projects: [{ id: PROJECTS[0].id, name: "Write a song…", auto: true, created_at: new Date(NOW - 46_000).toISOString() }] });
    expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Write a song…");
  });

  it("is gone without a trace when its message is not sent", async () => {
    const { window, document, chatProjects } = await boot([], { projects: [] });
    signedIn(window);
    chatProjects.startNew();
    const id = chatProjects.begin(title);
    document.getElementById("newRunButton").click();
    expect([chatProjects.about(id), chatProjects.all(), chatProjects.armed()]).toEqual([null, [], null]);
    expect(window.fetch).not.toHaveBeenCalled();
  });

  it("stays as long as its message waits for the connection, also over a reload, and is over when that is taken back", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window);
    const waiting = new Set();
    window.App.connectOutbox = { begins: id => waiting.has(id), apart: vi.fn() };
    const id = chatProjects.begin(title), sketch = chatProjects.sketch(id);
    expect([chatProjects.all(), sketch.name]).toEqual([[], chatProjects.nameOf(id)]);
    waiting.add(id);
    chatProjects.awaited([sketch]);
    chatProjects.disarm();
    expect(chatProjects.all().map(project => project.id)).toEqual([id]);
    const reloaded = await boot([], { projects: [] }), again = reloaded.chatProjects;
    reloaded.window.App.connectOutbox = window.App.connectOutbox;
    again.awaited([sketch]);
    expect([again.about(id).name, again.unsaved(id)]).toEqual([sketch.name, true]);
    // The list of the account does not know it yet, and once it does, it is an ordinary one.
    again.renew([]);
    expect(again.known(id)).toBe(true);
    again.renew([{ id, name: "Birthday song" }]);
    expect([again.about(id).name, again.unsaved(id), again.sketch(id)]).toEqual(["Birthday song", false, null]);
    waiting.clear();
    chatProjects.awaited([]);
    expect(chatProjects.known(id)).toBe(false);
  });

  it("takes its message along nowhere once it is deleted without consens having heard of it", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async () => { throw new TypeError("Failed to fetch"); });
    window.App.connectOutbox = { begins: () => true, apart: vi.fn() };
    const id = chatProjects.begin(title);
    expect(await chatProjects.made(id)).toBe(id);
    chatProjects.disarm();
    chatProjects.remove(id);
    await chatProjects.settle();
    expect([chatProjects.known(id), await chatProjects.made(id), window.App.connectOutbox.apart.mock.calls]).toEqual([false, null, [[id]]]);
    expect(window.App.showPopup).not.toHaveBeenCalled();
  });

  it("lets the message go out as a chat of its own where the project cannot be made", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async () => ({ ok: false, status: 409, json: async () => ({ error: "You can keep up to 100 projects." }) }));
    chatProjects.startNew();
    const id = chatProjects.begin(title);
    expect(await chatProjects.made(id)).toBeNull();
    expect(chatProjects.about(id)).toBeNull();
    expect(window.App.showPopup).toHaveBeenCalledTimes(1);
    expect(await chatProjects.made("p_gone00000000")).toBeNull();
  });
});

describe("projects in the chat list", () => {
  const CHATS = [
    { id: "a", timestamp: ago(0) },
    { id: "t1", timestamp: ago(3), project_id: "p_aaaaaaaaaaaa" },
    { id: "t2", timestamp: ago(1), project_id: "p_aaaaaaaaaaaa" },
    { id: "m1", timestamp: ago(0), project_id: "p_bbbbbbbbbbbb", pinned: true, pinned_at: ago(0) },
    { id: "p", timestamp: ago(40), pinned: true, pinned_at: ago(1) },
  ];

  it("has one row for a project by its last chat, and a pinned chat keeps its own", async () => {
    const { document } = await boot(CHATS, { projects: PROJECTS });
    expect(layout(document)).toEqual(["Pinned", "m1", "p", "Today", "a", "Yesterday", "Thesis", "bookmarksLoadMore"]);
    expect(["a", "t1", "m1"].map(id => placeOf(document, id))).toEqual(["", "Thesis", "Move"]);
    expect(document.querySelector('[data-id="t1"]').classList.contains("in-project")).toBe(true);
    const list = document.getElementById("bookmarksContainer");
    expect([list.className, document.getElementById("sidebarProjects").hidden]).toEqual(["is-plain", false]);
  });

  it("has no project on any chat, for an account without any", async () => {
    const { window, document } = await boot([{ id: "a", timestamp: ago(0), project_id: "p_gone00000000" }]);
    expect(layout(document)).toEqual(["Today", "a", "bookmarksLoadMore"]);
    expect(document.querySelector('[data-id="a"]').classList.contains("in-project")).toBe(false);
    expect(placeOf(document, "a")).toBe("");
    expect(document.getElementById("bookmarksContainer").className).toBe("is-plain");
    // The way to the first one is there for whoever is signed in, and for nobody else.
    expect(document.getElementById("sidebarProjects").hidden).toBe(false);
    window.App.chatProjects.reset();
    window.App.chatList.sync();
    expect(document.getElementById("sidebarProjects").hidden).toBe(true);
  });

  it("offers the projects a chat can move to, and nothing where there is none", async () => {
    const { window, document, chatProjects } = await boot(CHATS, { projects: PROJECTS });
    signedIn(window);
    const button = document.querySelector(".bookmark-menu-button");
    chatProjects.pickFor(button, ["a"]);
    const items = [...document.querySelectorAll('.bookmark-menu [role="menuitemradio"]')];
    expect(items.map(item => item.textContent)).toEqual(["Move", "Thesis"]);
    expect(document.querySelector(".bookmark-menu input, .bookmark-menu [data-action='new']")).toBeNull();
    items[1].click();
    expect(placeOf(document, "a")).toBe("Thesis");
    const none = await boot([{ id: "a", timestamp: ago(0) }]);
    expect(none.chatProjects.choices()).toEqual([]);
  });

  it("begins a new chat in a project, and an ordinary one from the sidebar", async () => {
    const { document, chatProjects } = await boot(CHATS, { projects: PROJECTS });
    chatProjects.newChat("p_aaaaaaaaaaaa");
    expect([chatProjects.armed(), chatProjects.fixes()]).toEqual(["p_aaaaaaaaaaaa", true]);
    document.getElementById("newRunButton").click();
    expect([chatProjects.armed(), chatProjects.fixes()]).toEqual([null, false]);
  });

  it("moves a chat at once and puts it back when the server refuses", async () => {
    const data = [{ id: "a", timestamp: ago(0) }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    const user = { uid: "u1", getIdToken: async () => "token" };
    window.auth = { currentUser: user };
    window.App.showPopup = vi.fn();
    let answer;
    window.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve; }));

    const moving = chatProjects.move("a", "p_aaaaaaaaaaaa");
    expect(placeOf(document, "a")).toBe("Thesis");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    answer({ ok: false, status: 500, json: async () => ({ detail: "The chat could not be moved." }) });
    await moving;

    expect(placeOf(document, "a")).toBe("");
    expect(data[0].project_id).toBeNull();
    expect(window.App.showPopup).toHaveBeenCalledWith("This chat couldn’t be moved. Try again.");
    const [path, request] = window.fetch.mock.calls[0];
    expect(path).toBe("/bookmarks/a/project");
    expect(JSON.parse(request.body)).toEqual({ project_id: "p_aaaaaaaaaaaa" });
  });

  it("forgets a project the server no longer has, whatever language its sentence is in", async () => {
    const data = [{ id: "a", timestamp: ago(0) }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.showPopup = vi.fn();
    // main.py's error shape (error_body), the sentence as a German reader gets it.
    window.fetch = vi.fn(async () => ({ ok: false, status: 404,
      json: async () => ({ error: "Projekt nicht gefunden", code: "project_not_found" }) }));

    expect(await chatProjects.move("a", "p_aaaaaaaaaaaa")).toBe(false);

    expect(window.App.showPopup).toHaveBeenCalledWith("That project no longer exists.");
    expect(chatProjects.known("p_aaaaaaaaaaaa")).toBe(false);
  });

  it("sends a deletion still offering its Undo when asked to settle (logout)", async () => {
    const data = [{ id: "t1", timestamp: ago(1), project_id: "p_aaaaaaaaaaaa" }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.undoNotice = { show: options => ({ settle: () => options.onExpire(), focusAction() {} }) };
    window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ status: "success" }) }));

    chatProjects.remove("p_aaaaaaaaaaaa");
    expect(chatProjects.all()).toEqual([]);
    expect(window.fetch).not.toHaveBeenCalled();

    await chatProjects.settle();
    const [path, request] = window.fetch.mock.calls[0];
    expect(path).toBe("/projects/p_aaaaaaaaaaaa");
    expect(request.method).toBe("DELETE");
    expect(data[0].project_id).toBeNull();
  });
});
