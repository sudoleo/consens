/**
 * Projects in the chat list (static/js/chat-projects.js with chat-list.js).
 *
 * Every chat stands in one list by date and says its project; the list can
 * look into one project and then has only its chats; a chat naming a project
 * the account does not have is an ordinary chat; a search goes through all of
 * them; a move is optimistic and goes back when the server refuses it.
 */

import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 10, 19, 15, 0).getTime();
const DAY = 864e5;
const ago = (days) => new Date(NOW - days * DAY).toISOString();

async function boot(bookmarks, { projects = [], view = null } = {}) {
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/popover.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/chat-about.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden></button><input id="chatSearch" value=""><div id="bookmarksContainer">${bookmarks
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
  chatProjects.look(view);
  return { window, document, chatProjects };
}

// What a reader sees, top to bottom: rows by id, project rows by name,
// headings and buttons by their words.
function layout(document) {
  return Array.from(document.getElementById("bookmarksContainer").children)
    .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
    .map((node) => {
      if (node.classList.contains("chat-project")) return `[${node.querySelector(".chat-project-name").textContent}]`;
      if (node.classList.contains("chat-project-empty")) return "+chat";
      return node.dataset.id || node.id || node.textContent;
    });
}

const PROJECTS = [
  { id: "p_aaaaaaaaaaaa", name: "Thesis" },
  { id: "p_bbbbbbbbbbbb", name: "Move" },
];

const placeOf = (document, id) => document.querySelector(`[data-id="${id}"] .chat-place`).textContent;

describe("projects in the chat list", () => {
  it("keeps the new project field in its menu through word selection", async () => {
    const { document, chatProjects } = await boot([{ id: "a", timestamp: ago(0) }]);
    const button = document.querySelector(".bookmark-menu-button");
    chatProjects.pickFor(button, ["a"]);
    const field = document.querySelector(".bookmark-menu-field input");
    field.value = "仕事";
    expectWordSelection(field);
    expect(pressKey(field, "Escape")).toBe(true);
    expect(field.isConnected).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("keeps a project rename through word selection and cancels on the next Escape", async () => {
    const { document } = await boot([], { projects: [PROJECTS[0]], view: PROJECTS[0].id });
    document.querySelector(".chat-project .bookmark-menu-button").click();
    document.querySelector('.bookmark-menu-item[data-action="rename"]').click();
    const field = document.querySelector(".bookmark-rename-input");
    field.value = "仕事";
    expectWordSelection(field);
    expect(pressKey(field, "Escape")).toBe(true);
    expect(field.isConnected).toBe(false);
    expect(document.querySelector(".chat-project-name").textContent).toBe("Thesis");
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

  it("has every chat once, by its date, and says on each which project it stands in", async () => {
    const { document } = await boot(CHATS, { projects: PROJECTS });
    expect(layout(document)).toEqual(["Pinned", "m1", "p", "Today", "a", "Yesterday", "t2", "Previous 7 days", "t1", "bookmarksLoadMore"]);
    expect(["a", "t1", "m1"].map(id => placeOf(document, id))).toEqual(["", "Thesis", "Move"]);
    expect(document.querySelector('[data-id="t1"]').classList.contains("in-project")).toBe(true);
    const list = document.getElementById("bookmarksContainer");
    expect([list.className, document.getElementById("sidebarProjects").hidden]).toEqual(["is-plain", false]);
  });

  it("has one line per chat, and no project on any, for an account without any", async () => {
    const { window, document } = await boot([{ id: "a", timestamp: ago(0), project_id: "p_gone00000000" }]);
    expect(layout(document)).toEqual(["Today", "a", "bookmarksLoadMore"]);
    expect(document.querySelector('[data-id="a"]').classList.contains("in-project")).toBe(false);
    expect(document.querySelector('[data-id="a"]').classList.contains("is-short")).toBe(true);
    expect(document.getElementById("bookmarksContainer").className).toBe("is-plain");
    // The way to the first one is there for whoever is signed in, and for nobody else.
    expect(document.getElementById("sidebarProjects").hidden).toBe(false);
    window.App.chatProjects.reset();
    window.App.chatList.sync();
    expect(document.getElementById("sidebarProjects").hidden).toBe(true);
  });

  it("opens the page of a project from the menu, looks into it for that page, and leads back at all chats", async () => {
    const { window, document, chatProjects } = await boot(CHATS, { projects: PROJECTS });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.watch = { openProject: vi.fn() };
    document.getElementById("sidebarProjects").click();
    const items = [...document.querySelectorAll('.bookmark-menu [role="menuitemradio"]')];
    // The last used first.
    expect(items.map(item => item.textContent)).toEqual(["Move", "Thesis"]);
    items[1].click();
    // What the list shows beside the page is the page's to say (project-page.js).
    expect([window.App.watch.openProject.mock.calls, chatProjects.viewed()]).toEqual([[["p_aaaaaaaaaaaa", { focus: true }]], null]);
    chatProjects.look("p_aaaaaaaaaaaa");
    expect(layout(document)).toEqual(["[Thesis]", "t2", "t1"]);
    expect([chatProjects.viewed(), chatProjects.isOpen("p_aaaaaaaaaaaa")]).toEqual(["p_aaaaaaaaaaaa", true]);
    // Its older chats come with it.
    await vi.waitFor(() => expect(window.fetch.mock.calls[0]?.[0]).toBe("/projects/p_aaaaaaaaaaaa/bookmarks"));
    expect(document.querySelectorAll(".bookmark:not(.is-short)")).toHaveLength(0);
    // A search goes through every chat.
    document.getElementById("chatSearch").value = "m";
    window.App.chatList.sync();
    expect(layout(document)).toContain("m1");
    expect(layout(document)).not.toContain("[Thesis]");
    document.getElementById("chatSearch").value = "";
    window.App.chatList.sync();
    const name = document.querySelector(".chat-project-toggle");
    expect(name.getAttribute("aria-label")).toBe("Thesis. Project page");
    name.click();
    expect([window.App.watch.openProject.mock.calls.length, chatProjects.viewed()]).toEqual([2, "p_aaaaaaaaaaaa"]);
    document.querySelector(".chat-project-back").click();
    expect(chatProjects.viewed()).toBeNull();
    expect(layout(document)).toContain("m1");
  });

  it("begins the new chat in the project it looks into", async () => {
    const { document, chatProjects } = await boot(CHATS, { projects: PROJECTS, view: "p_aaaaaaaaaaaa" });
    document.getElementById("newRunButton").click();
    expect(chatProjects.armed()).toBe("p_aaaaaaaaaaaa");
    chatProjects.look(null);
    document.getElementById("newRunButton").click();
    expect(chatProjects.armed()).toBeNull();
  });

  it("offers a new chat where the project has none", async () => {
    const { document, chatProjects } = await boot([{ id: "a", timestamp: ago(0) }], { projects: PROJECTS, view: "p_aaaaaaaaaaaa" });
    expect(layout(document)).toEqual(["[Thesis]", "+chat"]);
    document.querySelector(".chat-project-empty").click();
    expect(chatProjects.armed()).toBe("p_aaaaaaaaaaaa");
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
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]], view: "p_aaaaaaaaaaaa" });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.undoNotice = { show: options => ({ settle: () => options.onExpire(), focusAction() {} }) };
    window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ status: "success" }) }));

    document.querySelector('[data-project-id="p_aaaaaaaaaaaa"] .bookmark-menu-button').click();
    document.querySelector('.bookmark-menu-item[data-action="delete"]').click();
    expect(window.fetch).not.toHaveBeenCalled();

    await chatProjects.settle();
    const [path, request] = window.fetch.mock.calls[0];
    expect(path).toBe("/projects/p_aaaaaaaaaaaa");
    expect(request.method).toBe("DELETE");
    expect(data[0].project_id).toBeNull();
  });
});
