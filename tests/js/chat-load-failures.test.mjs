import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

// What the sidebar and an opened chat do when the server answers with an
// error on the way (firebase.js loadBookmarks, loadBookmarkConversation).
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

function slice(start, end) {
  const from = FIREBASE.indexOf(start);
  return FIREBASE.slice(from, FIREBASE.indexOf(end, from));
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body,
  text: async () => JSON.stringify(body) });
// A proxy's error page in front of a restarting server.
const page = status => ({ ok: false, status, json: async () => { throw new SyntaxError("Unexpected token <"); },
  text: async () => "<html><body>Bad Gateway</body></html>" });

describe("the chat list", () => {
  function list(responses) {
    const { window, document } = loadScripts(["static/js/request-deadline.js"], { body: '<div id="bookmarksContainer"></div>' });
    window.bookmarksData = [];
    window.App.chatList = { sync() {}, toTime: Date.parse };
    const calls = { error: 0, more: 0, popups: [] };
    window.App.showPopup = text => calls.popups.push(text);
    const fetch = vi.fn(async () => {
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    });
    const load = Function("window", "document", "fetch", "calls", "console", `
      const auth = {currentUser: {uid: 'user', getIdToken: async () => 'token'}};
      const authState = {generation: 1};
      let bookmarksLoading = false, bookmarksLoadRequestId = 0, bookmarksNextCursor = null, bookmarksThrough = null, keptBookmarks = null;
      const isCurrentAuthenticatedUser = () => true;
      const restoreRegistryRunRows = () => {};
      const renderBookmarksLoadMore = () => { calls.more += 1; calls.cursor = bookmarksNextCursor; };
      const syncActiveBookmark = () => {};
      const upsertBookmarkMeta = item => {
        const previous = window.bookmarksData.findIndex(meta => meta.id === item.id);
        if (previous !== -1) { window.bookmarksData[previous] = item; return; }
        window.bookmarksData.push(item);
        const row = document.createElement('div');
        row.className = 'bookmark';
        row.dataset.id = row.textContent = item.id;
        document.getElementById('bookmarksContainer').append(row);
      };
      const bookmarksLoaded = true, bookmarkWriteAllowed = () => true, sessionUid = () => 'user';
      const undoableBookmarkDeletes = new Set(), settlingBookmarks = new Set();
      const noteBookmarkChange = () => {}, addListRows = appendBookmarkPage;
      ${slice("async function pinBookmark(", "// Deleted on another page.")}
      Object.assign(window, { pinBookmark, takeBookmarkChange });
      const renderBookmarksLoadError = container => { calls.error += 1; container.replaceChildren(); };
      ${slice("const ANSWER_MS", "// This module runs before the deferred app bundle")}
      ${slice("const BOOKMARK_MIN_NEW_ROWS", "async function loadBookmarkDetail(")}
      ${slice("window.loadAllBookmarkMetadata = function", "window.loadBookmarks = loadBookmarks;")}
      return loadBookmarks;
    `)(window, document, fetch, calls, { error() {} });
    return { load, calls, document, fetch, window };
  }

  const firstRows = Array.from({ length: 34 }, (_, index) => ({
    id: String(index), timestamp: new Date(Date.UTC(2026, 9, 15, 0, 0, 35 - index)).toISOString(),
  }));

  it("restores the archived boundary row in a second tab before loading the page behind it", async () => {
    const restored = { id: "at-cursor", timestamp: "2026-10-15T00:00:01.000Z" };
    const { load, window } = list([
      json(200, { bookmarks: firstRows, next_cursor: "page-2", page_through: restored.timestamp }),
      json(200, { bookmarks: [{ id: "older", timestamp: "2026-10-15T00:00:00.000Z" }] }),
    ]);
    await load();
    window.takeBookmarkChange(restored);
    window.takeBookmarkChange({ id: "older", timestamp: "2026-10-15T00:00:00.000Z" });
    expect(window.bookmarksData.at(-1).id).toBe("at-cursor");
    await load({ append: true });
    expect(window.bookmarksData.slice(34).map(row => row.id)).toEqual(["at-cursor", "older"]);
  });

  it("keeps a confirmed unpin when an older page arrives afterwards", async () => {
    const pinned = { id: "pin", pinned: true };
    const delayed = Promise.withResolvers();
    const { load, window, fetch } = list([
      json(200, { bookmarks: firstRows, pinned: [{ ...pinned }], next_cursor: "page-2" }),
      delayed.promise, json(200, { bookmark: { id: "pin", pinned: false } }),
    ]);
    await load();
    const next = load({ append: true });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await window.pinBookmark("pin", false);
    delayed.resolve(json(200, { bookmarks: [pinned, { id: "other" }] }));
    await next;
    expect(window.bookmarksData.filter(item => item.id === "pin").map(item => item.pinned)).toEqual([false]);
    expect(window.bookmarksData.at(-1).id).toBe("other");
  });

  it("finishes a search started while the initial list is on its way", async () => {
    const first = Promise.withResolvers();
    const rows = Array.from({ length: 35 }, (_, i) => ({ id: String(i) }));
    const { load, window, document, fetch } = list([first.promise, json(200, { bookmarks: [{ id: "older" }] })]);
    const opening = load();
    const search = window.loadAllBookmarkMetadata();
    const same = window.loadAllBookmarkMetadata();
    first.resolve(json(200, { bookmarks: rows, next_cursor: "page-2" }));
    expect(search).toBeInstanceOf(Promise);
    expect(await Promise.all([opening, search, same])).toEqual([true, true, true]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".bookmark:last-child").textContent).toBe("older");
    expect(window.loadAllBookmarkMetadata()).toBeNull();
  });

  it.each([{}, { bookmarks: [{ id: "wrong" }], next_cursor: "page-2" }])("keeps the cursor for retry on an incomplete or repeated page (%j)", async bad => {
    const { load, calls, document, fetch } = list([
      json(200, { bookmarks: [{ id: "a" }], next_cursor: "page-2" }),
      json(200, bad),
      json(200, { bookmarks: [{ id: "b" }] }),
    ]);
    await load({ loadAll: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(calls.cursor).toBe("page-2");
    expect(calls.popups).toEqual(["More chats couldn’t be loaded."]);
    await load({ append: true });
    expect([...document.querySelectorAll(".bookmark")].map(row => row.textContent)).toEqual(["a", "b"]);
  });

  it("keeps the first page when a page loaded after it for chats in closed projects fails", async () => {
    // Two rows only: the next page comes at once (sparse), and fails.
    const { load, calls, document, fetch } = list([
      json(200, { bookmarks: [{ id: "a" }, { id: "b" }], next_cursor: "page-2" }),
      json(503, { detail: "Service unavailable" }),
    ]);
    expect(await load()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([...document.querySelectorAll(".bookmark")].map(row => row.textContent)).toEqual(["a", "b"]);
    expect(calls.error).toBe(0);
    expect(calls.popups).toEqual([]);
    // "Load more" asks for the page that failed.
    expect(calls.more).toBe(1);
    expect(calls.cursor).toBe("page-2");
  });

  // The search loads every page; a term found in none of the loaded chats
  // reads as "no such chat" when some pages stayed out.
  it("says so when the search could load only some of the chats", async () => {
    const { load, calls, document } = list([
      json(200, { bookmarks: [{ id: "a" }, { id: "b" }], next_cursor: "page-2" }),
      json(503, { detail: "Service unavailable" }),
    ]);
    expect(await load({ append: true, loadAll: true })).toBe(true);
    expect([...document.querySelectorAll(".bookmark")].map(row => row.textContent)).toEqual(["a", "b"]);
    expect(calls.error).toBe(0);
    expect(calls.popups).toEqual(["More chats couldn’t be loaded."]);
    expect(calls.cursor).toBe("page-2");
  });

  it("reports a partial list to the search that started it and retries only the missing page", async () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({ id: String(i) }));
    const { load, window, fetch, calls } = list([
      json(200, { bookmarks: rows, next_cursor: "page-2" }),
      json(200, { bookmarks: [{ id: "older" }], next_cursor: "page-3" }),
      json(503, {}),
      json(200, { bookmarks: [{ id: "last" }] }),
    ]);
    expect(await load()).toBe(true);
    expect(await window.loadAllBookmarkMetadata()).toBe(false);
    expect(calls.cursor).toBe("page-3");
    expect(await window.loadAllBookmarkMetadata()).toBe(true);
    expect(fetch.mock.calls.slice(-2).map(([url]) => url)).toEqual(Array(2).fill("/bookmarks?limit=35&cursor=page-3"));
  });

  it("still says so when the first page fails", async () => {
    const { load, calls, document } = list([new TypeError("Failed to fetch")]);
    expect(await load()).toBe(false);
    expect(calls.error).toBe(1);
    expect(document.querySelectorAll(".bookmark")).toHaveLength(0);
  });
});

describe("an opened chat's messages", () => {
  function conversation(responses, { missing = () => "" } = {}) {
    const { window } = loadScripts(["static/js/request-deadline.js"]);
    const remember = vi.fn();
    window.App.agentMcp = { remember };
    const fetch = vi.fn(async () => responses.shift());
    const load = Function("window", "fetch", "turnMissing", `
      const auth = {currentUser: {uid: 'user', getIdToken: async () => 'token'}};
      const authState = {generation: 1};
      const isCurrentAuthenticatedUser = () => true;
      ${slice("function normalizeConversationTurn(turn) {", "function bookmarkFallbackTurn(")}
      ${slice("const ANSWER_MS", "// This module runs before the deferred app bundle")}
      ${slice("async function loadConversationPage", "const isChatId =")}
      return Object.assign(loadBookmarkConversation, { earlier: loadEarlierPage });
    `)(window, fetch, missing);
    return { load, fetch, remember };
  }
  const CHAT = "a".repeat(32);
  const turns = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `t${from + i}`, status: "completed", question: "Q", consensus: "A", position: from + i }));
  const asked = fetch => fetch.mock.calls.map(([url]) => new URL(url, "https://x").searchParams).map(query => [query.get("order"), query.get("limit"), query.get("cursor")]);

  it("does not mistake an empty successful response for the start of the chat", async () => {
    const { load } = conversation([json(200, {})]);
    await expect(load.earlier("b1", "c51")).rejects.toThrow();
  });

  it("come with the newest page alone, which says where the ones before it are", async () => {
    const { load, fetch } = conversation([json(200, { order: "newest", chat_id: CHAT, turns: turns(31, 50), has_more: true, next_cursor: "c31", running: { id: "r" } })]);
    const loaded = await load("b1");
    expect(asked(fetch)).toEqual([["newest", "20", null]]);
    expect(loaded.turns.map(turn => turn.id)).toEqual(turns(31, 50).map(turn => turn.id));
    expect(loaded.turns[0].earlier).toEqual({ chat: "b1", chatId: CHAT, cursor: "c31" });
    expect(loaded.running).toEqual({ id: "r" });
  });

  it("go back at once as far as the message the chat opens at", async () => {
    const { load, fetch } = conversation([
      json(200, { order: "newest", chat_id: CHAT, turns: turns(101, 120), has_more: true, next_cursor: "c101", running: null }),
      json(200, { order: "newest", chat_id: CHAT, turns: turns(51, 100), has_more: true, next_cursor: "c51", running: { id: "stale" } }),
      json(200, { order: "newest", chat_id: CHAT, turns: turns(1, 50), has_more: false, next_cursor: null }),
    ], { missing: (id, list) => (list.some(turn => turn.id === "t60") ? "" : "t60") });
    const loaded = await load("b1");
    expect(asked(fetch)).toEqual([["newest", "20", null], ["newest", "50", "c101"]]);
    expect(loaded.turns.map(turn => turn.position)).toEqual(turns(51, 120).map(turn => turn.position));
    expect(loaded.turns[0].earlier.cursor).toBe("c51");
    // Only the newest page knows what runs.
    expect(loaded.running).toBeNull();
  });

  it("are more than one page where hardly any of the first is shown", async () => {
    const hidden = turns(11, 30).map((turn, i) => (i < 18 ? { ...turn, consensus: "" } : turn));
    const { load, fetch } = conversation([
      json(200, { order: "newest", chat_id: CHAT, turns: hidden, has_more: true, next_cursor: "c11" }),
      json(200, { order: "newest", chat_id: CHAT, turns: turns(1, 10), has_more: false }),
    ]);
    const loaded = await load("b1");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(loaded.turns).toHaveLength(30);
    expect(loaded.turns[0].earlier).toBeUndefined();
  });

  it("are read whole, from the start, where the computer's program is from before that order", async () => {
    const { load, fetch } = conversation([
      json(200, { chat_id: "pc_1", turns: turns(1, 20), has_more: true, next_cursor: "n20" }),
      json(200, { chat_id: "pc_1", turns: turns(21, 70), has_more: true, next_cursor: "n70" }),
      json(200, { chat_id: "pc_1", turns: turns(71, 72), has_more: false, running: { id: "now" } }),
    ]);
    const loaded = await load("pc_1");
    expect(asked(fetch).map(([, , cursor]) => cursor)).toEqual([null, "n20", "n70"]);
    expect(loaded.turns.map(turn => turn.position)).toEqual(turns(1, 72).map(turn => turn.position));
    expect(loaded.turns[0].earlier).toBeUndefined();
    expect(loaded.running).toEqual({ id: "now" });
  });

  it("include the server selection for editing the first question, only for chats saved here", async () => {
    const chat = "a".repeat(32), ids = ["b".repeat(32)];
    const { load, remember } = conversation([
      json(200, { chat_id: chat, mcp_servers: ids, turns: [] }),
      json(200, { chat_id: "pc_home_" + chat, mcp_servers: ids, turns: [] }),
    ]);
    await load("b1");
    await load("pc_home_" + chat);
    expect(remember.mock.calls).toEqual([[chat, ids]]);
  });

  it("are asked for again after a proxy's error page, which is no JSON", async () => {
    const { load, fetch } = conversation([page(502), json(200, { chat_id: "c1", turns: [{ id: "t1" }] })]);
    const loaded = await load("b1");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(loaded.chatId).toBe("c1");
    expect(loaded.turns.map(turn => turn.id)).toEqual(["t1"]);
  });

  it("does not immediately ask an offline computer again while preloading", async () => {
    const { load, fetch } = conversation([json(503, { code: "device_offline" })]);
    await expect(load("b1")).rejects.toMatchObject({ code: "device_offline" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("are not asked for again when the server refuses them", async () => {
    const { load, fetch } = conversation([json(404, { detail: "Not found" })]);
    await expect(load("b1")).rejects.toThrow("Not found");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
