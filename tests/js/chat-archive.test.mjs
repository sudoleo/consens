/**
 * The archive of settled chats (static/js/chat-archive.js).
 *
 * "Archived chats" in the account menu lists what Settle moved out of the
 * sidebar, as the server sends it (latest settled first); the search finds a
 * chat by its name or question; Unarchive hands it to firebase.js and takes
 * it off the list, a refusal keeps it; opening a chat closes the dialog.
 */

import { describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";
import { loadScripts } from "./helpers/appWindow.mjs";

const ARCHIVE = [
  { id: "b_newest", title: "Heat pump plan", query: "Which heat pump for an old house?", archived_at: "2026-12-09T10:00:00Z" },
  { id: "b_older", title: "Running shoes", query: "Adidas or Asics?", archived_at: "2026-11-02T10:00:00Z" },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function boot({ archive = ARCHIVE, status = 200, unarchive } = {}) {
  const { window, document } = loadScripts(["static/js/modal-dialog.js", "static/js/chat-archive.js"], {
    before(win) {
      win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
      win.App = { authState: { generation: 1 } };
    },
  });
  const requests = [];
  window.fetch = vi.fn(async (url, init) => {
    requests.push([init?.method || "GET", String(url)]);
    return { ok: status < 400, status, json: async () => ({ status: "success", bookmarks: archive }) };
  });
  const unarchived = [];
  window.App.bookmarkUi = {
    unarchive: vi.fn(unarchive || (async (id) => { unarchived.push(id); return { id }; })),
    deleteChat: vi.fn(async () => {}),
  };
  window.openBookmark = vi.fn();
  return { window, document, requests, unarchived };
}

async function open(harness) {
  harness.window.App.chatArchive.open();
  await flush();
  await flush();
  return harness.document.getElementById("chatArchiveDialog");
}

const names = (dialog) => [...dialog.querySelectorAll(".chat-archive-name")].map((node) => node.textContent);
const status = (dialog) => dialog.querySelector(".chat-archive-status");

describe("archived chats", () => {
  it("a late page cannot bring back a project chat restored while loading", async () => {
    const harness = boot({ archive: [] });
    let next;
    const local = { id: "pc_mac_a", title: "Work" };
    harness.window.App.connectArchive = { load: async show => {
      show([local]);
      await new Promise(resolve => { next = resolve; });
      show([local, { id: "pc_mac_b", title: "Notes" }]);
      return [];
    } };
    const dialog = await open(harness);
    dialog.querySelector(".chat-archive-restore").click();
    await flush();
    next();
    await flush();
    expect(names(dialog)).toEqual(["Notes"]);
  });

  it("keeps a computer's archive usable during a cloud outage without replacing the total", async () => {
    const harness = boot({ status: 503 });
    const { App } = harness.window;
    App.archiveCount = { exact: vi.fn(), mark: vi.fn() };
    App.connectArchive = { load: async show => { show([{ id: "pc_mac_a", title: "Work" }]); return []; } };
    const dialog = await open(harness);
    expect(names(dialog)).toEqual(["Work"]);
    expect(status(dialog).textContent).toContain("consens.io");
    expect(App.archiveCount.exact).not.toHaveBeenCalled();
    dialog.querySelector(".chat-archive-restore").click();
    await flush();
    expect(harness.unarchived).toEqual(["pc_mac_a"]);
    expect(names(dialog)).toEqual([]);
  });

  it("names the missing computer even when there are no other archived chats", async () => {
    const harness = boot({ archive: [] });
    harness.window.App.connectArchive = { load: async () => ["Mini"] };
    const dialog = await open(harness);
    expect(status(dialog).textContent).toContain("Mini");
  });

  it("keeps a restore pending when another computer replies and when the search changes", async () => {
    let finish, show;
    const harness = boot({ unarchive: () => new Promise(resolve => { finish = resolve; }) });
    harness.window.App.connectArchive = { load: async add => { show = add; return []; } };
    const dialog = await open(harness);
    const action = () => dialog.querySelector('li[data-id="b_newest"] .chat-archive-restore');
    action().click();
    show([{ id: "pc_mac_a", title: "Work" }]);
    expect(action().disabled).toBe(true);
    const search = dialog.querySelector(".chat-archive-search");
    search.value = "heat";
    search.dispatchEvent(new harness.window.Event("input"));
    action().click();
    expect(harness.window.App.bookmarkUi.unarchive).toHaveBeenCalledTimes(1);
    finish(null);
    await flush();
    expect(action().disabled).toBe(false);
  });

  it("discards a delete confirmation after closing and reopening the archive", async () => {
    const harness = boot();
    let answer;
    harness.window.App.confirm = () => new Promise(resolve => { answer = resolve; });
    const dialog = await open(harness);
    dialog.querySelector(".chat-archive-delete").click();
    harness.window.App.chatArchive.close();
    await open(harness);
    answer(true);
    await flush();
    expect(harness.window.App.bookmarkUi.deleteChat).not.toHaveBeenCalled();
  });

  it("lists the settled chats as the server orders them, each with when it was settled", async () => {
    const harness = await boot();
    const dialog = await open(harness);

    expect(dialog.open).toBe(true);
    expect(harness.requests).toEqual([["GET", "/bookmarks/archived"]]);
    expect(names(dialog)).toEqual(["Heat pump plan", "Running shoes"]);
    // The chat's own words are not the app's to translate.
    expect(dialog.querySelector(".chat-archive-name").hasAttribute("data-i18n-skip")).toBe(true);
    // The whole name as the row's tooltip, also untranslated.
    const row = dialog.querySelector(".chat-archive-open");
    expect([row.title, row.hasAttribute("data-i18n-skip")]).toEqual(["Heat pump plan", true]);
    expect(dialog.querySelector(".chat-archive-when").textContent).toMatch(/^Settled /);
    expect(dialog.querySelector(".chat-archive-lede").hidden).toBe(false);
    expect(dialog.querySelector(".chat-archive-search").hidden).toBe(false);
    // The bin has no word on screen: its name is for screen readers and the tooltip.
    const bin = dialog.querySelector('[data-action="delete"]');
    expect([bin.getAttribute("aria-label"), bin.title, bin.textContent]).toEqual(["Delete", "Delete", ""]);
    expect(status(dialog).hidden).toBe(true);
  });

  it("removes a deleted row even when an older archive arrives again", async () => {
    const harness = boot(), app = harness.window.App;
    const dialog = await open(harness);
    app.bookmarkUi.canWrite = id => id !== "b_newest";
    app.chatArchive.gone("b_newest");
    expect(names(dialog)).toEqual(["Running shoes"]);
    expect(names(await open(harness))).toEqual(["Running shoes"]);
  });

  it("joins the archives of the user's computers by when each chat was settled, and says whose are missing", async () => {
    const harness = boot();
    const there = [{ id: "pc_mac_a", title: "On the Mac", archived_at: "2026-11-20T10:00:00Z", archived: true }];
    harness.window.App.connectArchive = { load: vi.fn(async show => { show(there); return ["Mini"]; }), why: () => "" };
    harness.window.App.connect = { chat: id => (id.startsWith("pc_") ? { device: "mac" } : null), chatComputer: () => "Mac" };
    const dialog = await open(harness);
    expect(names(dialog)).toEqual(["Heat pump plan", "On the Mac", "Running shoes"]);
    expect(dialog.querySelectorAll(".chat-archive-when")[1].textContent).toContain("Mac");
    expect(dialog.textContent).toContain("Mini isn’t reachable. Its archived chats are missing here.");
  });

  it("tells the number at the menu what it holds, once every computer has answered", async () => {
    const harness = boot();
    const told = [];
    harness.window.App.archiveCount = Object.fromEntries(["exact", "mark", "doubt"].map(name =>
      [name, (...args) => told.push([name, ...args])]));
    let answered;
    harness.window.App.connectArchive = { why: () => "",
      load: show => new Promise(resolve => { answered = () => { show([{ id: "pc_mac_a", title: "On the Mac", archived_at: "2026-11-20T10:00:00Z" }]); resolve([]); }; }) };
    const dialog = await open(harness);
    expect(told).toEqual([]);
    answered();
    await flush();
    expect(told).toEqual([["exact", ["b_newest", "pc_mac_a", "b_older"]]]);

    dialog.querySelector('li[data-id="b_older"] [data-action="unarchive"]').click();
    await flush();
    expect(told[1]).toEqual(["mark", ["b_older"], false]);
  });

  it("is not needed for its number to be forgotten at logout", () => {
    const source = readFileSync(new URL("../../static/firebase.js", import.meta.url), "utf8");
    const logout = source.split("function clearAuthenticatedUiState() {")[1].split("\n}\n")[0];
    expect(logout).toContain("App?.archiveCount?.reset?.()");
  });

  it("finds a chat by its name or its question and says when nothing matches", async () => {
    const harness = await boot();
    const dialog = await open(harness);
    const search = dialog.querySelector(".chat-archive-search");

    search.value = "old house";
    search.dispatchEvent(new harness.window.Event("input"));
    expect(names(dialog)).toEqual(["Heat pump plan"]);

    search.value = "shoes";
    search.dispatchEvent(new harness.window.Event("input"));
    expect(names(dialog)).toEqual(["Running shoes"]);

    search.value = "tax";
    search.dispatchEvent(new harness.window.Event("input"));
    expect(names(dialog)).toEqual([]);
    expect(status(dialog).textContent).toBe("No archived chats match “tax”");
  });

  it("says what an empty archive is for and that a failed load can be tried again", async () => {
    const empty = await open(await boot({ archive: [] }));
    expect(names(empty)).toEqual([]);
    expect(empty.querySelector(".chat-archive-search").hidden).toBe(true);
    expect(empty.querySelector(".chat-archive-lede").hidden).toBe(true);
    expect(status(empty).textContent).toBe("Chats you mark as settled in their menu wait here.");

    const failed = await open(await boot({ status: 500 }));
    expect(status(failed).textContent).toBe("Your archived chats couldn’t be loaded. Try again.");
  });

  it("unarchives a chat into the list and keeps one the server refused", async () => {
    const harness = await boot();
    const dialog = await open(harness);

    dialog.querySelector('li[data-id="b_older"] [data-action="unarchive"]').click();
    await flush();
    expect(harness.unarchived).toEqual(["b_older"]);
    expect(names(dialog)).toEqual(["Heat pump plan"]);
    expect(status(dialog).textContent).toBe("Chat unarchived. It’s back in your chats.");

    harness.window.App.bookmarkUi.unarchive.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Archive failed (500)"), { status: 500 });
    });
    dialog.querySelector('li[data-id="b_newest"] [data-action="unarchive"]').click();
    await flush();
    expect(names(dialog)).toEqual(["Heat pump plan"]);
    expect(dialog.querySelector('li[data-id="b_newest"] [data-action="unarchive"]').disabled).toBe(false);
    expect(status(dialog).textContent).toBe("This chat couldn’t be unarchived. Try again.");
  });

  it("opens a chat in place of the dialog", async () => {
    const harness = await boot();
    const dialog = await open(harness);

    dialog.querySelector('li[data-id="b_newest"] .chat-archive-open').click();

    expect(dialog.open).toBe(false);
    expect(harness.window.openBookmark).toHaveBeenCalledWith("b_newest");
  });

  it("takes Settings along unseen, so it does not light up between the archive and the chat", async () => {
    const harness = boot();
    const { window, document } = harness;
    document.body.insertAdjacentHTML("beforeend", '<dialog id="systemPromptModal" open></dialog>');
    const settings = document.getElementById("systemPromptModal");
    const dialog = await open(harness);
    const closed = [];
    window.App.modalDialog = { isOpen: node => node.hasAttribute("open"),
      close(node) { closed.push([node.id, node.style.transition]); node.removeAttribute("open"); } };

    dialog.querySelector('li[data-id="b_newest"] .chat-archive-open').click();

    expect(closed).toEqual([["chatArchiveDialog", ""], ["systemPromptModal", "none"]]);
    expect(window.openBookmark).toHaveBeenCalledWith("b_newest");
    await vi.waitFor(() => expect(settings.style.transition).toBe(""));
  });

  it("deletes a chat only after the question, then shows the archive as the server keeps it", async () => {
    const harness = await boot();
    const dialog = await open(harness);
    harness.window.App.confirm = vi.fn(async () => false);

    dialog.querySelector('li[data-id="b_older"] [data-action="delete"]').click();
    await flush();
    expect(harness.window.App.bookmarkUi.deleteChat).not.toHaveBeenCalled();

    harness.window.App.confirm = vi.fn(async () => true);
    dialog.querySelector('li[data-id="b_older"] [data-action="delete"]').click();
    await flush();
    await flush();
    expect(harness.window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
    expect(harness.window.App.bookmarkUi.deleteChat).toHaveBeenCalledWith("b_older");
    expect(harness.requests).toEqual([["GET", "/bookmarks/archived"], ["GET", "/bookmarks/archived"]]);
  });
});
