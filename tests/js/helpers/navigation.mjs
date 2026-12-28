/**
 * The page's navigation without a server: the loader (cut out of firebase.js,
 * an ES module with Firebase imports), chat-address.js, composer-drafts.js,
 * run-registry.js and connect-chats.js reach() as they are, Watches a double
 * of watch.js.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, vi } from "vitest";

import { ROOT, loadScripts } from "./appWindow.mjs";

const read = file => readFileSync(path.join(ROOT, file), "utf8");
const FIREBASE = read("static/firebase.js");
function slice(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`not found: ${start} … ${end}`);
  return source.slice(from, to);
}
// The clock is a double: jsdom takes a step in the history with two timers, one
// started by the other, and on a busy computer any real wait may end before
// the second.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
export const later = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
export const chat = (id, turns = [{ id: "t1", question: "Q", status: "completed", consensus: `answer of ${id}` }]) =>
  ({ bookmark: { id, chat_id: `c-${id}`, title: id }, turns, conversationLoadFailed: false, running: null });

const BODY = `<button id="newRunButton"></button>
  <aside class="sidebar"><div id="bookmarksContainer">${["a", "b", "c"].map(id => `<div class="bookmark" data-id="${id}"></div>`).join("")}</div></aside>
  <main class="container"></main><textarea id="questionInput"></textarea>`;

// `server`: id -> the chat, "gone", or a promise of either. `behind`: the
// entry before the one that is loaded.
export function load(address = "/app", server = {}, { behind = "", before = null, files = [] } = {}) {
  const ctx = loadScripts(["static/js/run-registry.js", "static/js/chat-address.js", "static/js/dictated-text.js", "static/js/composer-drafts.js", ...files], { body: BODY, before(window) {
    window.history.replaceState(behind ? { chatStep: 0 } : null, "", behind || address);
    if (behind) window.history.pushState({ chatStep: 1 }, "", address);
    window.matchMedia = () => ({ matches: false });
    window.innerWidth = 1400;
    window.scrollTo = () => {};
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App = { expectedSession: () => ({ verified: true, uid: "u1" }), showPopup: vi.fn(),
      t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]) };
    before?.(window);
  } });
  const { window, document } = ctx;
  const { App } = window, registry = App.runRegistry;
  document.body.classList.add("is-hero");
  const away = new Set(), waking = [];
  App.connect = { load: () => new Promise(resolve => waking.push(resolve)), chatComputer: () => "Mac" };
  const isAway = id => away.has(id);
  const reach = Function("App", "isAway", `${slice(read("static/js/connect-chats.js"), "async function reach(", "// The search looks")} return reach;`)(App, isAway);
  App.connectChats = { isAway, reach, forget: id => document.querySelector(`.bookmark[data-id="${id}"]`)?.remove() };
  App.chatScroll = { closeMenu: vi.fn(() => document.querySelector(".sidebar").classList.remove("active")), opened: vi.fn() };
  App.usageLimit = { hide: vi.fn() };
  const watching = () => document.body.classList.contains("is-watch-view");
  App.watch = {
    open() {
      registry.stay();
      if (window.location.pathname === "/app") {
        App.chatAddress.returning(false);
        window.history.pushState({ watchPage: true }, "", "/app/watches");
      }
      document.body.classList.add("is-watch-view");
    },
    leave: vi.fn(() => {
      if (!watching()) return;
      document.body.classList.remove("is-watch-view");
      if (!window.history.state?.watchPage) return;
      App.chatAddress.returning();
      window.history.back();
    }),
  };
  window.addEventListener("popstate", () => {
    const covered = window.location.pathname !== "/app";
    if (covered) registry.stay();
    document.body.classList.toggle("is-watch-view", covered);
  });
  window.exitHeroMode = () => document.body.classList.remove("is-hero");
  // As run-view.js: a run on screen stands in the thread.
  registry.setProjector(run => { if (run) window.exitHeroMode(); });
  window.clearResponseBoxes = ({ keepRunSelection } = {}) => { if (!keepRunSelection) registry.clearVisible(); };
  document.getElementById("newRunButton").addEventListener("click", () => {
    App.watch.leave();
    window.clearResponseBoxes();
    document.body.classList.add("is-hero");
  });
  const asked = [];
  const answer = async id => {
    asked.push(id);
    const view = await server[id];
    if (view === "offline") throw Object.assign(new Error("Computer unreachable"), { code: "device_offline" });
    if (view === "gone") throw Object.assign(new Error("Bookmark not found"), { gone: true });
    if (!view) throw new Error("500");
    return structuredClone(view);
  };
  // Detail and transcript of a chat are one answer here.
  let asking;
  const drawn = [];
  const draw = (bookmark, turns, { unasked = false } = {}) => {
    drawn.push([bookmark.id, turns.length]);
    window.exitHeroMode();
    registry.showSavedView({ bookmarkId: bookmark.id }, { bookmarkId: bookmark.id, chatId: bookmark.chat_id }, { unasked });
  };
  const deleted = new Set();
  const keep = Function("window", "document", "auth", "authState", "bookmarkWriteAllowed", "isCurrentAuthenticatedUser",
    "clearPreparedBookmarkShareResult", "loadBookmarkDetail", "loadBookmarkConversation", "loadSingleBookmarkUI", "CSS", "console",
    "trackAppEvent", "deleted",
    `const bookmarkViewCache = new Map(), BOOKMARK_VIEW_CACHE_SIZE = 10, bookmarkDetailCache = new Map();
    let bookmarkAhead = null, openedBookmarkId = null;
    const sessionUid = () => auth.currentUser?.uid || null;
    const deletedBookmarkKeys = deleted, bookmarkMutationKey = (_uid, id) => id;
    const BOOKMARK_AHEAD_MS = 5000, bookmarkChanges = new Map();
    ${slice(FIREBASE, 'window.addEventListener("consensio:run-registry-change", event => {', "function publishAuthState(")}
    ${slice(FIREBASE, "function activeBookmarkId(", "// Chats of consens whose entry is there")}
    let bookmarkAsks = 0;
    ${slice(FIREBASE, "const chatsWithoutMessages", "function bookmarkChangesOf(")}
    ${slice(FIREBASE, "function bookmarkChangesOf(", "// A fully loaded list needs")}
    ${slice(FIREBASE, "function leaveDeletedChat(", "function deleteBookmarkWithUndo(")}
    window.App.bookmarkUi = { refresh: id => checkShownBookmark(id, null), gone: bookmarkId => dropGoneBookmark(bookmarkId, { quiet: true }) };
    return { leaveDeletedChat, press: loadBookmarkAhead, keepAhead: keepBookmarkAhead, forgetView: id => bookmarkViewCache.delete(id), seen: id => bookmarkViewCache.get(id) };`)(
    window, document, window.auth, { generation: 1 }, (_uid, id) => !deleted.has(id), uid => uid === window.auth.currentUser?.uid, () => {}, async () => (await asking).bookmark, async id => {
      const { bookmark, ...rest } = await (asking = answer(id));
      return { chatId: bookmark.chat_id, ...rest };
    }, draw,
    { escape: value => value }, { warn() {}, error() {} }, () => {}, deleted);
  const settled = async () => { document.dispatchEvent(new window.Event("DOMContentLoaded"));
    window.__consensioAuthState = { known: true, uid: "u1" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: "u1" } }));
    await later(); };
  return Object.assign(ctx, { ...keep, registry, server, away, waking, asked, drawn, settled, App, watching,
    // As deleteBookmarkWithUndo and deleteBookmark, here at once.
    remove(id) {
      const wasOpen = registry.opening() === id || (registry.getSelectedConversationIdentity()?.bookmarkId || registry.visible()?.bookmark.id) === id;
      deleted.add(id);
      registry.blockBookmarkMutation(id);
      if (wasOpen) keep.leaveDeletedChat();
    },
    type(text) {
      const input = document.getElementById("questionInput");
      input.value = text;
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    },
    typed: () => document.getElementById("questionInput").value,
    open: window.openBookmark, hero: () => document.body.classList.contains("is-hero"),
    row: id => document.querySelector(`.bookmark[data-id="${id}"]`),
    go: async step => { window.history.go(step); await later(40); },
    // The chat on screen, the one that loads, and the address.
    at: () => [registry.getSelectedConversationIdentity()?.bookmarkId || registry.visible()?.bookmark.id || "", registry.opening(), window.location.hash] });
}
export function held() {
  let give;
  const promise = new Promise(resolve => { give = resolve; });
  return Object.assign(promise, { give });
}
export const all = () => ({ a: chat("a"), b: chat("b"), c: chat("c") });
