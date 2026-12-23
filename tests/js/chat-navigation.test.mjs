/**
 * Which chat is wanted, decided in one place (run-registry.js intend/intent):
 * the loader (firebase.js openBookmark), the address (chat-address.js) and the
 * registry run here together, only the server is a double.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { ROOT, loadScripts } from "./helpers/appWindow.mjs";

const read = file => readFileSync(path.join(ROOT, file), "utf8");
const FIREBASE = read("static/firebase.js");
function slice(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`not found: ${start} … ${end}`);
  return source.slice(from, to);
}
const later = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const chat = (id, turns = [{ id: "t1", question: "Q", status: "completed", consensus: `answer of ${id}` }]) =>
  ({ bookmark: { id, chat_id: `c-${id}`, title: id }, turns, conversationLoadFailed: false, running: null });

const BODY = `<button id="newRunButton"></button>
  <aside class="sidebar"><div id="bookmarksContainer">${["a", "b", "c"].map(id => `<div class="bookmark" data-id="${id}"></div>`).join("")}</div></aside>
  <main class="container"></main>`;

// `server`: id -> the chat, "gone", or a promise of either.
function load(address = "/app", server = {}) {
  const ctx = loadScripts(["static/js/run-registry.js", "static/js/chat-address.js"], { body: BODY, before(window) {
    window.history.replaceState(null, "", address);
    window.matchMedia = () => ({ matches: false });
    window.innerWidth = 1400;
    window.scrollTo = () => {};
    window.auth = { currentUser: { uid: "u1" } };
    window.App = { expectedSession: () => ({ verified: true, uid: "u1" }), showPopup: vi.fn(),
      t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]) };
  } });
  const { window, document } = ctx;
  const { App } = window, registry = App.runRegistry;
  document.body.classList.add("is-hero");
  const away = new Set(), waking = [];
  App.connect = { load: () => new Promise(resolve => waking.push(resolve)), chatComputer: () => "Mac" };
  const isAway = id => away.has(id);
  const reach = Function("App", "isAway", `${slice(read("static/js/connect-chats.js"), "async function reach(", "// The search looks")} return reach;`)(App, isAway);
  App.connectChats = { isAway, reach, forget: id => document.querySelector(`.bookmark[data-id="${id}"]`)?.remove() };
  window.exitHeroMode = () => document.body.classList.remove("is-hero");
  window.clearResponseBoxes = ({ keepRunSelection } = {}) => { if (!keepRunSelection) registry.clearVisible(); };
  document.getElementById("newRunButton").addEventListener("click", () => {
    window.clearResponseBoxes();
    document.body.classList.add("is-hero");
  });
  const asked = [];
  const answer = async id => {
    asked.push(id);
    const view = await server[id];
    if (view === "gone") throw Object.assign(new Error("Bookmark not found"), { gone: true });
    if (!view) throw new Error("500");
    return structuredClone(view);
  };
  const drawn = [];
  const draw = (bookmark, turns) => {
    drawn.push([bookmark.id, turns.length]);
    window.exitHeroMode();
    registry.showSavedView({ bookmarkId: bookmark.id }, { bookmarkId: bookmark.id, chatId: bookmark.chat_id });
  };
  const keep = Function("window", "document", "auth", "authState", "bookmarkWriteAllowed", "isCurrentAuthenticatedUser",
    "clearPreparedBookmarkShareResult", "loadBookmarkDetail", "loadBookmarkConversation", "loadSingleBookmarkUI", "CSS", "console",
    "trackAppEvent",
    `const bookmarkViewCache = new Map(), BOOKMARK_VIEW_CACHE_SIZE = 10, bookmarkDetailCache = new Map();
    let bookmarkAhead = null, openedBookmarkId = null;
    const BOOKMARK_AHEAD_MS = 5000, bookmarkChanges = new Map();
    ${slice(FIREBASE, 'window.addEventListener("consensio:run-registry-change", event => {', "function publishAuthState(")}
    ${slice(FIREBASE, "function activeBookmarkId(", "// Detail and transcript of one chat")}
    const loadBookmarkView = loadBookmarkDetail;
    ${slice(FIREBASE, "const bookmarkChangesOf", "// A fully loaded list needs")}
    ${slice(FIREBASE, "function leaveDeletedChat(", "function deleteBookmarkWithUndo(")}
    return { press: loadBookmarkAhead, keepAhead: keepBookmarkAhead, forgetView: id => bookmarkViewCache.delete(id) };`)(
    window, document, window.auth, { generation: 1 }, () => true, () => true, () => {}, answer, null, draw,
    { escape: value => value }, { warn() {}, error() {} }, () => {});
  const settled = async () => { document.dispatchEvent(new window.Event("DOMContentLoaded"));
    window.__consensioAuthState = { known: true, uid: "u1" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: "u1" } }));
    await later(); };
  return Object.assign(ctx, { ...keep, registry, server, away, waking, asked, drawn, settled, App,
    open: window.openBookmark, hero: () => document.body.classList.contains("is-hero"),
    row: id => document.querySelector(`.bookmark[data-id="${id}"]`),
    go: async step => { window.history.go(step); await later(40); },
    // The chat on screen, the one that loads, and the address.
    at: () => [registry.getSelectedConversationIdentity()?.bookmarkId || registry.visible()?.bookmark.id || "", registry.opening(), window.location.hash] });
}
function held() {
  let give;
  const promise = new Promise(resolve => { give = resolve; });
  return Object.assign(promise, { give });
}
const all = () => ({ a: chat("a"), b: chat("b"), c: chat("c") });

describe("a chat on a computer that is away", () => {
  it("does not take the screen from the one chosen while it was asked for", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.away.add("a");
    const first = ctx.open("a");
    await ctx.open("b");
    ctx.away.clear();
    ctx.waking[0]();
    expect(await first).toBeUndefined();
    await later();
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);

    // Nor does it say anything about itself any more.
    ctx.away.add("a");
    const again = ctx.open("a");
    ctx.document.getElementById("newRunButton").click();
    ctx.waking[1]();
    await again;
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
    expect(ctx.at()).toEqual(["", "", ""]);
  });

  it("gives the start screen back when it stays away and another chat was left loading for it", async () => {
    const slow = held();
    const ctx = load("/app", { ...all(), b: slow });
    await ctx.settled();
    const loading = ctx.open("b");
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.waking[0]();
    expect(await first).toBe(false);
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat is on Mac. The computer isn’t reachable right now.");
    slow.give(chat("b"));
    await loading;
    await later(60);
    expect(ctx.at()).toEqual(["", "", ""]);
    expect([ctx.hero(), ctx.document.querySelector(".thread-opening")]).toEqual([true, null]);
  });

  it("is let go of by a message sent in the chat on screen", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("b");
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.registry.stay();
    ctx.away.clear();
    ctx.waking[0]();
    await first;
    expect(ctx.at()[0]).toBe("b");
  });

  it("is still opened when a run comes back by itself meanwhile", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.registry.create({ unasked: true, question: "Q", bookmarkId: "c", config: { executionMode: "agent" } });
    ctx.away.clear();
    ctx.waking[0]();
    expect(await first).toBe(true);
    expect(ctx.at()[0]).toBe("a");
  });
});

describe("Back while the chat of the load is on its way", () => {
  it("opens the chat of the address, not the one that comes late", async () => {
    const slow = held();
    const page = load("/app#chat=b", { ...all(), b: slow });
    page.window.history.replaceState({ chatStep: 0 }, "", "/app#chat=a");
    page.window.history.pushState({ chatStep: 1 }, "", "/app#chat=b");
    await page.settled();
    expect(page.registry.opening()).toBe("b");
    await page.go(-1);
    slow.give(chat("b"));
    await later();
    expect(page.at()).toEqual(["a", "", "#chat=a"]);
  });

  it("also before that chat was asked for", async () => {
    const page = load("/app#chat=b", all());
    page.window.history.replaceState({ chatStep: 0 }, "", "/app#chat=a");
    page.window.history.pushState({ chatStep: 1 }, "", "/app#chat=b");
    await page.go(-1);
    expect(page.registry.opening()).toBe("a");
    await page.settled();
    expect(page.at()).toEqual(["a", "", "#chat=a"]);
    expect(page.asked).toEqual(["a"]);
  });

  it("goes to the start screen when that is what the address says", async () => {
    const slow = held();
    const page = load("/app#chat=b", { ...all(), b: slow });
    page.window.history.replaceState({ chatStep: 0 }, "", "/app");
    page.window.history.pushState({ chatStep: 1 }, "", "/app#chat=b");
    await page.settled();
    await page.go(-1);
    slow.give(chat("b"));
    await later();
    expect(page.at()).toEqual(["", "", ""]);
    expect(page.hero()).toBe(true);
  });
});

describe("a run picked up again in its own chat", () => {
  const longer = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "the new answer" }]);
  const follower = { unasked: true, question: "Next", bookmarkId: "a", config: { executionMode: "agent" }, metadata: { historyMissing: true } };

  it("gives way to the whole chat once it is over", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create(follower);
    ctx.registry.setStatus(run.runId, "succeeded");
    ctx.server.a = longer;
    await ctx.open("a", { unasked: true });
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    expect(ctx.registry.visible()).toBeNull();
  });

  it("is not drawn over by the check of the chat it took over", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const slow = held();
    ctx.server.a = slow;
    const check = ctx.open("a");
    const run = ctx.registry.create(follower);
    slow.give(longer);
    await check;
    expect(ctx.registry.visible()).toBe(run);
  });
});

describe("a chat deleted in another tab", () => {
  it("is not left standing from memory: the page says so and goes to the start screen", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    await later();
    ctx.server.a = "gone";
    await ctx.go(-1);
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat no longer exists.");
    expect(ctx.at()).toEqual(["", "", ""]);
    expect([ctx.hero(), ctx.row("a")]).toEqual([true, null]);
    // Its entry is the start screen's now, and Forward still leads to b.
    await ctx.go(1);
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
  });

  it("does not disturb the chat chosen meanwhile, and is not shown again", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    const slow = held();
    ctx.server.a = slow;
    const back = ctx.open("a");
    await ctx.open("c");
    slow.give("gone");
    await back;
    expect(ctx.at()[0]).toBe("c");
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
    const before = ctx.drawn.length;
    expect(await ctx.open("a")).toBe(false);
    expect(ctx.drawn).toHaveLength(before);
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat no longer exists.");
  });

  it("does not cut off the chats that Forward still leads to", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    for (const id of ["a", "b", "c"]) { await ctx.open(id); await later(); }
    await ctx.go(-2);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    // Not in memory any more, so it is asked for.
    ctx.forgetView("b");
    ctx.server.b = "gone";
    const length = ctx.window.history.length;
    await ctx.go(1);
    expect(ctx.window.history.length).toBe(length);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    await ctx.go(1);
    expect(ctx.at()).toEqual(["c", "", "#chat=c"]);
  });
});

describe("a chat whose answer ends while it is asked for", () => {
  const longer = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "the new answer" }]);
  it.each([["the mouse button goes down", "press"], ["its row is clicked", "open"]])("is asked for once more after %s", async (_, how) => {
    const old = held();
    const ctx = load("/app", { ...all(), a: old });
    await ctx.settled();
    const opening = ctx[how]("a");
    ctx.server.a = longer;
    ctx.keepAhead("a");
    old.give(chat("a"));
    await (how === "press" ? ctx.open("a") : opening);
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
  });
});
