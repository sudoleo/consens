/**
 * Several chats at once (static/js/chat-select.js): what a click picks while
 * a selection is on, what ends it, and what goes to the server.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const CAR = "p_aaaaaaaaaaaa";
const TAX = "p_bbbbbbbbbbbb";
const IDS = ["a", "b", "c", "d"];

async function boot({ agreed = true, places = {}, plan = "", knows = true } = {}) {
  const requests = [];
  const server = { answer: (body) => ({ done: body.ids, missing: [], failed: [] }), status: 200 };
  const opened = vi.fn();
  const { window, document } = loadScripts([
    "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/connect-archive.js", "static/js/connect-archive-work.js", "static/js/chat-select.js",
  ], {
    body: `<div class="sidebar active"><div id="bookmarksContainer">${IDS.map((id) =>
      `<div class="bookmark" data-id="${id}"><p role="button" tabindex="0">${id}</p><button class="bookmark-menu-button"></button></div>`).join("")}
      </div></div>`,
    before(win) {
      // jsdom lays nothing out: every row that is not folded is on screen.
      win.Element.prototype.getClientRects = function () { return this.classList.contains("is-folded") ? [] : [{}]; };
      win.bookmarksData = IDS.map((id, index) => ({
        id, timestamp: `2026-12-2${4 - index}T10:00:00Z`, project_id: places[id] || null }));
      win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      win.App = {
        showPopup: vi.fn(), authState: { generation: 1 }, confirm: vi.fn(async () => agreed),
        bookmarkUi: { settleChats: vi.fn(), deleteChats: vi.fn() },
        undoNotice: { show: vi.fn(() => ({ settle() {}, focusAction() {} })) },
        connect: { chat: (id) => (id === plan ? { device: "mac", chat: `bare-${id}` } : null), knows: () => knows, devices: () => [{ id: "mac", name: "Mac", online: true }],
          fetch: vi.fn(async (path, options) => {
            requests.push([options.method, `mac:${path}`, options.body ? JSON.parse(options.body) : null]);
            return { ok: server.mac !== 503, status: server.mac || 200, json: async () => ({}) };
          }) },
      };
      win.fetch = vi.fn(async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : null;
        if (options.method !== "GET") requests.push([options.method, path, body]);
        return { ok: server.status === 200, status: server.status,
          json: async () => (server.status === 404 ? { error: "Project not found", code: "project_not_found" }
            : path === "/bookmarks/bulk" ? server.answer(body) : { bookmarks: [] }) };
      });
    },
  });
  await window.App.chatProjects.adopt([{ id: CAR, name: "Car" }, { id: TAX, name: "Tax" }]);
  window.App.chatList.sync();
  document.querySelectorAll(".bookmark").forEach((row) => {
    row.classList.remove("is-folded");
    row.querySelector("p").addEventListener("click", () => opened(row.dataset.id));
  });
  const press = (id, options = {}) => document.querySelector(`.bookmark[data-id="${id}"] > p`)
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ...options }));
  const picked = () => [...document.querySelectorAll(".is-picked")].map((row) => row.dataset.id).sort();
  const act = (action) => document.querySelector(`.chat-select-action[data-action="${action}"]`).click();
  const key = (name) => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  return { window, document, app: window.App, requests, server, opened, press, picked, act, key,
    count: () => document.querySelector(".chat-select-count")?.textContent };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("selecting chats", () => {
  it("picks instead of opening once it is on, and ends with the last pick taken back", async () => {
    const { app, press, picked, opened, count } = await boot();
    press("a");
    expect(opened).toHaveBeenCalledWith("a");
    app.chatSelect.start("a");
    press("c");
    expect(picked()).toEqual(["a", "c"]);
    expect(count()).toBe("2 selected");
    expect(opened).toHaveBeenCalledTimes(1);
    press("a");
    expect(count()).toBe("1 selected");
    press("c");
    expect(app.chatSelect.active()).toBe(false);
    press("c");
    expect(opened).toHaveBeenLastCalledWith("c");
  });

  it("goes on with Cmd or Ctrl, and with Shift takes every row in between", async () => {
    const { press, picked, opened, key, app } = await boot();
    app.chatSelect.start("a");
    press("b", { metaKey: true });
    press("a", { metaKey: true });
    expect(picked()).toEqual(["b"]);
    press("b", { metaKey: true });
    app.chatSelect.start("b");
    press("d", { shiftKey: true });
    expect(picked()).toEqual(["b", "c", "d"]);
    expect(opened).not.toHaveBeenCalled();
    key("Escape");
    expect(app.chatSelect.active()).toBe(false);
    expect(picked()).toEqual([]);
  });

  it("opens a chat in its own tab with Cmd or Ctrl while nothing is picked", async () => {
    const { app, press, opened, picked } = await boot({ plan: "b" });
    app.chatAddress = { openTab: vi.fn() };
    press("a", { metaKey: true });
    press("b", { ctrlKey: true });
    expect(app.chatAddress.openTab.mock.calls).toEqual([["a"], ["b"]]);
    expect(app.chatSelect.active()).toBe(false);
    expect(picked()).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("moves chats on the user's own computer along, told to consens by their id alone", async () => {
    const { app, press, picked, document, requests, server } = await boot({ plan: "b" });
    app.chatSelect.start("a");
    press("c", { shiftKey: true });
    expect(picked()).toEqual(["a", "b", "c"]);
    expect(document.querySelector('.chat-select-action[data-action="move"]').disabled).toBe(false);
    const outcome = await app.chatSelect.send("move", ["a", "b", "c"], CAR);
    expect(requests).toEqual([["POST", "/projects/plan-chats", { chats: ["bare-b"], project_id: CAR }],
      ["POST", "/bookmarks/bulk", { action: "move", ids: ["a", "c"], project_id: CAR }]]);
    expect([...outcome.done].sort()).toEqual(["a", "b", "c"]);
    server.status = 404;
    await expect(app.chatSelect.send("move", ["b"], CAR)).rejects.toMatchObject({ status: 404 });
  });

  it("sends each chat to where it lives and joins what both say", async () => {
    const { app, requests, server } = await boot({ plan: "b" });
    const outcome = await app.chatSelect.send("archive", ["a", "b", "c"]);
    expect(requests).toEqual([["PATCH", "mac:/bookmarks/b/archive", { archived: true }], ["POST", "/bookmarks/bulk", { action: "archive", ids: ["a", "c"] }]]);
    expect([...outcome.done].sort()).toEqual(["a", "b", "c"]);
    server.mac = 503;
    const second = await app.chatSelect.send("delete", ["a", "b"]);
    expect([[...second.done], [...second.failed]]).toEqual([["a"], ["b"]]);
  });

  it("settles nothing on a computer whose program does not know how", async () => {
    const { app, press, document } = await boot({ plan: "b", knows: false });
    const settled = () => document.querySelector('.chat-select-action[data-action="settle"]').disabled;
    app.chatSelect.start("b");
    expect(settled()).toBe(true);
    press("a");
    expect(settled()).toBe(false);
  });

  it("says before deleting what stays on the computer", async () => {
    const { app, act } = await boot({ plan: "b", agreed: false });
    app.chatSelect.start("b");
    act("delete");
    expect(app.confirm).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("stay in their folders") }));
  });

  it("starts by name with nothing picked, and only when there is something to pick", async () => {
    const { window, document, app, press, count, picked } = await boot();
    expect(app.chatSelect.possible()).toBe(true);
    app.chatSelect.start();
    expect(count()).toBe("Select");
    const disabled = () => [...document.querySelectorAll(".chat-select-action:disabled")].map(node => node.dataset.action);
    expect(disabled()).toEqual(["settle", "move", "delete"]);
    // A list that changes meanwhile does not end it.
    document.querySelector('.bookmark[data-id="d"]').remove();
    await settle();
    press("b");
    expect(picked()).toEqual(["b"]);
    expect(disabled()).toEqual([]);
    app.chatSelect.stop();
    window.bookmarksData = [];
    expect(app.chatSelect.possible()).toBe(false);
  });

  it("drops a chat that is gone from the list", async () => {
    const { window, document, app, press, count } = await boot();
    app.chatSelect.start("a");
    press("b");
    window.bookmarksData = window.bookmarksData.filter((meta) => meta.id !== "b");
    document.querySelector('.bookmark[data-id="b"]').remove();
    await settle();
    expect(count()).toBe("1 selected");
  });

  it("asks before deleting and keeps the selection when the answer is no", async () => {
    const no = await boot({ agreed: false });
    no.app.chatSelect.start("a");
    no.press("b");
    no.act("delete");
    await settle();
    expect(no.app.confirm.mock.calls[0][0].title).toBe("Delete 2 chats?");
    expect(no.app.bookmarkUi.deleteChats).not.toHaveBeenCalled();
    expect(no.picked()).toEqual(["a", "b"]);

    const yes = await boot();
    yes.app.chatSelect.start("a");
    yes.press("b");
    yes.act("delete");
    await settle();
    expect(yes.app.bookmarkUi.deleteChats).toHaveBeenCalledWith(["a", "b"]);
    expect(yes.app.chatSelect.active()).toBe(false);
  });
});

describe("moving several chats", () => {
  const pickProject = (document, name) => [...document.querySelectorAll(".bookmark-menu .bookmark-menu-item")]
    .find((item) => item.textContent.includes(name)).click();

  it("is one request, and Undo returns each chat to where it was", async () => {
    const { window, document, app, press, act, requests } = await boot({ places: { b: TAX } });
    app.chatSelect.start("a");
    press("b");
    act("move");
    pickProject(document, "Car");
    expect(app.chatSelect.active()).toBe(false);
    expect(window.bookmarksData.map((meta) => meta.project_id)).toEqual([CAR, CAR, null, null]);
    await settle(); await settle();
    expect(requests).toEqual([["POST", "/bookmarks/bulk", { action: "move", ids: ["a", "b"], project_id: CAR }]]);
    const notice = app.undoNotice.show.mock.calls[0][0];
    expect(notice.text).toBe("2 chats moved to Car");
    notice.onAction();
    await settle(); await settle();
    expect(window.bookmarksData.map((meta) => meta.project_id)).toEqual([null, TAX, null, null]);
    expect(requests.slice(1).map(([method, path, body]) => [method, path, body.project_id])).toEqual([
      ["PATCH", "/bookmarks/a/project", null], ["PATCH", "/bookmarks/b/project", TAX]]);
  });

  it("puts back only what the server did not move", async () => {
    const { window, document, app, press, act, server } = await boot();
    server.answer = () => ({ done: ["a"], missing: [], failed: ["b"] });
    app.chatSelect.start("a");
    press("b");
    act("move");
    pickProject(document, "Car");
    await settle(); await settle();
    expect(window.bookmarksData.slice(0, 2).map((meta) => meta.project_id)).toEqual([CAR, null]);
    expect(app.showPopup).toHaveBeenCalledWith("Some chats couldn’t be moved. Try again.");
  });
});

describe("the request", () => {
  it("goes out in parts the server takes", async () => {
    const { app, requests } = await boot();
    const ids = Array.from({ length: 130 }, (_, index) => `chat_${index}`);
    const outcome = await app.chatSelect.send("archive", ids);
    expect(requests.map(([, , body]) => body.ids.length)).toEqual([100, 30]);
    expect(outcome.done.size).toBe(130);
  });

  it("names every chat of a refused part as failed", async () => {
    const { app, server } = await boot();
    server.status = 500;
    const outcome = await app.chatSelect.send("archive", ["a", "b"]);
    expect([...outcome.failed]).toEqual(["a", "b"]);
  });
});
