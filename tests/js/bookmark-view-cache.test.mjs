import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { ROOT, loadScripts } from "./helpers/appWindow.mjs";

/**
 * A chat seen a moment ago is back at once and checked in the background
 * (firebase.js openBookmark, bookmarkViewCache). A check whose transcript
 * request fails says nothing new about the chat: the full view on screen
 * stays (the fallback without the transcript, drawn over it, made the earlier
 * messages vanish and a popup say they could not be displayed).
 */
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

function slice(start, end) {
  const from = FIREBASE.indexOf(start);
  return FIREBASE.slice(from, FIREBASE.indexOf(end, from));
}

it.each([["asking", false], ["failed", false], ["done", true], ["snoozed", true]])(
  "offers a reminder according to the chat's current state (%s)", (state, offered) => {
    const { window, document } = loadScripts(["static/js/chat-snooze.js", "static/js/chat-about.js"], {
      body: '<div class="bookmark" data-id="a"><p>Saved</p><button></button></div>',
      before(win) {
        win.bookmarksData = [{ id: "a" }];
        win.App = { t: text => text, inbox: { on: () => true, standing: () => ({ state }) } };
      },
    });
    try {
      const row = document.querySelector(".bookmark");
      window.App.chatAbout.dress(row);
      const show = Function("window", "document", "canSettle", "closeBookmarkMenu",
        `${slice("const BOOKMARK_MENU_ITEMS =", "function labelBookmarkMenu(")}
         ${slice("let openBookmarkMenu =", "function deleteBookmarkRow(")}
         return showBookmarkMenu;`
      )(window, document, () => false, () => {});
      show(row.querySelector("button"));
      expect(document.querySelector('[data-action="pin"]')).not.toBeNull();
      expect(Boolean(document.querySelector('[data-action="snooze"]'))).toBe(offered);
    } finally { window.close(); }
  },
);

it("keeps the chat title through word selection until a separate Escape or Enter", () => {
  const { window, document } = loadScripts(["static/js/app-core.js"], {
    body: '<div class="bookmark" data-id="a"><p>Old</p></div>',
  });
  const row = document.querySelector(".bookmark");
  const rename = vi.fn(async () => null);
  const start = Function("window", "document", "renameBookmark", "bookmarkLabelText",
    `${slice("function startBookmarkRename(", "async function renameBookmark(")}; return startBookmarkRename;`
  )(window, document, rename, title => title);
  for (const key of ["Escape", "Enter"]) {
    start(row);
    const input = row.querySelector("input");
    input.value = "仕事";
    expectWordSelection(input);
    expect(rename).not.toHaveBeenCalled();
    expect(pressKey(input, key)).toBe(true);
    expect(input.isConnected).toBe(false);
  }
  expect(rename).toHaveBeenCalledExactlyOnceWith("a", "仕事");
});

// The part of run-registry.js the loader asks, without a run of its own.
function registryDouble(extra = {}) {
  let intents = 0;
  return { findByBookmarkId: () => null, visible: () => null, opening: () => "", getSelectedConversationIdentity: () => null,
    intent: () => intents, awaited: () => false, whenDecided: async () => {}, stay() {}, beginOpening() {}, failOpening() {},
    // As run-registry.js, without what it does to a choice that came to nothing.
    choose(id, work, { unasked = false } = {}) { const mine = unasked ? intents : ++intents; return work(() => mine === intents); },
    clearVisible: vi.fn(() => { intents += 1; }), ...extra };
}

function harness(views, { fetch = null } = {}) {
  // The phone menu (`menu`), the frames asked for and what happened, in order.
  const page = { menu: false, frames: [], log: [], opening: false };
  const win = { App: { chatScroll: { closeMenu() { if (page.menu) page.log.push("menu closes"); page.menu = false; },
      opened({ unasked = false } = {}) { if (!unasked) this.closeMenu(); } }, watch: {},
    runRegistry: registryDouble(), usageLimit: { hide: vi.fn() } },
    innerWidth: 390, requestAnimationFrame: run => page.frames.push(run) };
  const document = { hidden: false, body: { classList: { contains: () => false } },
    getElementById: () => ({ getAnimations: () => (page.slide ? [page.slide] : []) }),
    querySelector: selector => (selector === ".sidebar.active" ? page.menu : selector.includes("thread-opening") && page.opening) || null };
  const drawn = vi.fn();
  const cache = new Map();
  const details = new Map();
  let active = null;
  const loadBookmarkView = vi.fn(async id => views[id].shift());
  // Rename (renameBookmark) beside the opening, in the same scope.
  Function("window", "document", "auth", "authState", "bookmarkWriteAllowed", "syncActiveBookmark",
    "isCurrentAuthenticatedUser", "chatArrives", "hideChatOpening", "showChatOpening", "loadSingleBookmarkUI",
    "bookmarkViewCache", "BOOKMARK_VIEW_CACHE_SIZE", "bookmarkDetailCache", "activeBookmarkId",
    "trackAppEvent", "loadBookmarkView", "openedBookmarkId", "console", "fetch",
    "bookmarkAhead", "BOOKMARK_AHEAD_MS", "bookmarkChanges", "sessionUid",
    `${slice("function giveViewBack(", "// Detail and transcript of one chat")}
    ${slice("function bookmarkChangesOf(",  "window.loadAllBookmarkMetadata")}
    ${slice("async function renameBookmark(", "// Pin moves the chat")}
    Object.assign(window, { renameBookmark, press: loadBookmarkAhead, keepAhead: keepBookmarkAhead });`)(
    win, document, { currentUser: { uid: "owner", getIdToken: async () => "token" } }, { generation: 1 }, () => true,
    id => { active = id ?? active; page.log.push(`row ${active}`); }, () => true,
    () => { const lines = page.opening; return () => page.log.push(lines ? "arrives after lines" : "arrives"); },
    () => { page.opening = false; }, id => { page.opening = true; page.log.push(`skeleton ${id}`); return {}; },
    (bookmark, ...rest) => { page.log.push(`chat ${bookmark.id}`); drawn(bookmark, ...rest); }, cache, 10, details, () => active,
    () => {}, loadBookmarkView, null, { warn() {}, error() {} }, fetch, null, 5000, new Map(), () => "owner");
  return { press: win.press, keepAhead: win.keepAhead, open: win.openBookmark, rename: win.renameBookmark, drawn, cache, details, loadBookmarkView, win, page, document };
}

const turns = [
  { id: "t1", question: "First?", status: "completed", consensus: "Answer one" },
  { id: "t2", question: "Second?", status: "completed", consensus: "Answer two" },
];
const full = { bookmark: { id: "a", chat_id: "c".repeat(32), title: "A", responses: { consensus: "Answer two" } },
               turns, conversationLoadFailed: false, running: null };
const other = { bookmark: { id: "b", chat_id: "d".repeat(32), title: "B" }, turns: [], conversationLoadFailed: false, running: null };
const failed = { ...full, turns: [], conversationLoadFailed: true };

// The chat that did not open is one click away.
const again = expect.objectContaining({ tone: "error", action: { label: "Try again", onAction: expect.any(Function) } });

describe("a chat whose answer was picked up after a reload", () => {
  const joining = views => {
    const app = harness(views), run = { runId: "r1", metadata: { historyMissing: true } }, steps = app.page.log;
    Object.assign(app.win.App.runRegistry, { findByBookmarkId: () => run, isVisible: () => false, isExecuting: () => true,
      goOnFromSaved: id => steps.push(`history for ${id}`), show: id => steps.push(`run ${id}`) > 0 });
    return { ...app, run };
  };

  it("opens as it is saved, freshly read, and the running answer goes on in it", async () => {
    const app = joining({ a: [full] });
    app.cache.set("a", { ...full, turns: turns.slice(0, 1) });
    expect(await app.open("a")).toBe(true);
    expect(app.drawn.mock.calls.map(call => call[1])).toEqual([turns]);
    expect(app.page.log.slice(app.page.log.indexOf("chat a"))).toEqual(["chat a", "history for r1", "run r1", expect.stringContaining("arrives")]);
  });

  it("still shows the running answer where the chat cannot be read", async () => {
    const app = joining({ a: [] });
    app.loadBookmarkView.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await app.open("a")).toBe(true);
    expect([app.drawn.mock.calls.length, app.page.log.includes("run r1"), app.page.opening]).toEqual([0, true, false]);
  });
});

describe("a chat that is loading", () => {
  // The listener that takes the skeleton away, beside the real registry.
  function counted() {
    const app = loadScripts(["static/js/run-registry.js"]);
    const { window } = app;
    const user = { uid: "owner" };
    window.auth = { currentUser: user };
    Function("window", "hideChatOpening", "clearPreparedBookmarkShareResult",
      slice('window.addEventListener("consensio:run-registry-change", event => {', "function publishAuthState("))(
      window, () => { app.hidden = (app.hidden || 0) + 1; }, () => {});
    return { app, read: window.App.runRegistry.intent, registry: window.App.runRegistry };
  }

  it.each(["found", "left", "offline"])("reaches an old search result in a run before positioning the chat (%s)", async outcome => {
    const { app, registry } = counted();
    try {
      const { open, win, loadBookmarkView } = harness({});
      win.App.runRegistry = registry;
      const run = registry.create({ background: true, bookmarkId: "a", metadata: { agentTurnId: "t101" },
        historyTurns: [{ turn_id: "t81", earlier: { chat: "a", cursor: "older" } }] });
      const opened = win.App.chatScroll.opened = vi.fn();
      let finish;
      const reach = vi.fn(() => new Promise((resolve, reject) => {
        finish = () => outcome === "offline" ? reject(new Error("offline")) : resolve(true);
      }));
      win.App.followup = { reach };
      const opening = open("a", { turnId: "t1" });
      expect(registry.visible()).toBe(run);
      expect(reach).toHaveBeenCalledWith("t1");
      expect(opened).not.toHaveBeenCalled();
      if (outcome === "left") registry.clearVisible();
      finish();
      expect(await opening).toBe(outcome === "left" ? undefined : true);
      expect(opened).toHaveBeenCalledTimes(outcome === "left" ? 0 : 1);
      expect(loadBookmarkView).not.toHaveBeenCalled();
      // The newest message is on the live surface, never in the older pages.
      await open("a", { turnId: "t101" });
      expect(reach).toHaveBeenCalledTimes(1);
    } finally { app.dom.window.close(); }
  });

  it("is not dropped by a run that starts in the background, only by another view", () => {
    const { app, read, registry } = counted();
    registry.beginOpening("a");
    const before = read();
    const run = registry.create({ background: true, question: "Elsewhere", bookmarkId: "b", config: {} });
    registry.setStatus(run.runId, "running");
    expect([read(), app.hidden, registry.opening()]).toEqual([before, undefined, "a"]);
    registry.show(run.runId);
    expect(read()).toBe(before + 1);
    registry.create({ question: "Here", bookmarkId: "c", config: {} });
    expect(read()).toBe(before + 2);
    registry.clearVisible();
    expect(read()).toBe(before + 3);
  });
});

describe("a chat that is not whole any more", () => {
  function loader(error) {
    const App = {};
    const given = { view: null };
    Function("window", "authState", "auth", "accountDecided", "loadBookmarkConversation", "loadBookmarkDetail", "console", "given",
      `let bookmarkAsks = 0; ${slice("const chatsWithoutMessages", "function bookmarkChangesOf(")}
      given.load = loadBookmarkView; given.without = id => chatsWithoutMessages.has(id);`)(
      { App }, {}, { currentUser: {} }, null, async () => { if (error.now) throw error.now; return { chatId: "c1", turns, damaged: 1 }; },
      async id => ({ id, chat_id: "c1" }), { warn() {} }, given);
    return given;
  }

  it("is told apart from one that only did not load", async () => {
    const error = { now: Object.assign(new Error("no"), { gone: false }) };
    const { load, without } = loader(error);
    expect([(await load("a")).conversationLoadFailed, without("a")]).toEqual([true, false]);
    error.now.gone = true;
    expect([(await load("a")).conversationLoadFailed, without("a")]).toEqual([true, true]);
    error.now = null;
    expect([await load("a"), without("a")]).toMatchObject([{ conversationLoadFailed: false, damaged: 1 }, false]);
  });

  it("says that messages are missing when somebody opens it, and not again by itself", async () => {
    const { open, win } = harness({ a: [{ ...full, damaged: 2 }, { ...full, damaged: 2 }] });
    win.App.showPopup = vi.fn();
    await open("a", { unasked: true });
    expect(win.App.showPopup).not.toHaveBeenCalled();
    const again = harness({ a: [{ ...full, damaged: 2 }] });
    again.win.App.showPopup = vi.fn();
    await again.open("a");
    expect(again.win.App.showPopup.mock.calls).toEqual([[expect.stringContaining("damaged")]]);
  });

  it("that cannot be reached says so in words, never in the browser's own", async () => {
    const { open, win, loadBookmarkView } = harness({ pc_mac_a: [] });
    win.App.connect = { chat: () => ({ device: "mac" }) };
    win.App.userError = (error, { fallback }) => (/fetch/.test(error.message) ? "consens.io can’t be reached right now." : fallback);
    win.App.showPopup = vi.fn();
    loadBookmarkView.mockRejectedValue(new TypeError("Failed to fetch"));
    await open("pc_mac_a");
    expect(win.App.showPopup.mock.calls).toEqual([["consens.io can’t be reached right now.", again]]);
  });
});

describe("a chat back from the view cache", () => {
  // The allowance card (usage-limit.js) is about a question not sent in the
  // view it was refused in; the next chat drawn in its place takes it away.
  it("takes the refusal of an unsent question away with the view it was in", async () => {
    const { open, win } = harness({ a: [full, full], b: [other] });
    await open("a");
    expect(win.App.usageLimit.hide).toHaveBeenCalledTimes(1);
    await open("b");
    expect(win.App.usageLimit.hide).toHaveBeenCalledTimes(2);
  });

  it("keeps its full view when the background check's transcript fails", async () => {
    const { open, drawn, cache } = harness({ a: [full, failed], b: [other] });
    await open("a");
    await open("b");
    await open("a");

    // Drawn from the cache, never again from the failed check.
    expect(drawn).toHaveBeenCalledTimes(3);
    expect(drawn.mock.calls[2][1]).toBe(turns);
    expect(drawn.mock.calls[2][2].conversationLoadFailed).toBe(false);
    // The next return is still at once.
    expect(cache.get("a")).toBe(full);
  });

  it.each(["memory", "store"])("opens the fresh iPhone transcript once when it beats the first paint from %s", async source => {
    const { open, document, win, drawn, cache, loadBookmarkView } = harness({ a: [full] });
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    const previous = { ...full, turns: turns.slice(0, 1) };
    if (source === "memory") cache.set("a", previous);
    else win.App.keptChats = { view: async () => previous, keep: vi.fn() };
    expect(await open("a")).toBe(true);
    expect(loadBookmarkView).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(drawn.mock.calls[0][1]).toBe(turns);
    expect(cache.get("a")).toBe(full);
  });

  it("drops both copies if another iPhone chat wins during the check", async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { open, document, cache, drawn } = harness({ a: [pending], b: [other] });
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    cache.set("a", full);
    const opening = open("a");
    await open("b");
    finish(full);
    expect(await opening).toBeUndefined();
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(drawn.mock.calls[0][0].id).toBe("b");
  });

  it("keeps the complete iPhone copy when the check only has the bookmark", async () => {
    const { open, document, drawn, cache, loadBookmarkView } = harness({ a: [failed] });
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    cache.set("a", full);
    expect(await open("a")).toBe(true);
    expect(loadBookmarkView).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(drawn.mock.calls[0][1]).toBe(turns);
    expect(cache.get("a")).toBe(full);
  });

  it("is still drawn anew when the check finds a real change", async () => {
    const longer = { ...full, turns: [...turns, { id: "t3", question: "Third?", status: "completed", consensus: "Three" }] };
    const { open, drawn, cache } = harness({ a: [full, longer], b: [other] });
    await open("a");
    await open("b");
    await open("a");

    expect(drawn).toHaveBeenCalledTimes(4);
    expect(drawn.mock.calls[3][1]).toBe(longer.turns);
    expect(cache.get("a")).toBe(longer);
  });

  it("is drawn anew when the chat got its share result elsewhere", async () => {
    // Shared in another tab: the server noted a share result on the chat.
    const shared = { ...full, bookmark: { ...full.bookmark, share_result_id: "r1" } };
    const { open, drawn, cache } = harness({ a: [full, shared], b: [other] });
    await open("a");
    await open("b");
    await open("a");

    expect(drawn).toHaveBeenCalledTimes(4);
    expect(drawn.mock.calls[3][0].share_result_id).toBe("r1");
    expect(cache.get("a")).toBe(shared);
  });
});

describe("a chat that is not in memory", () => {
  // From the click on, the composer is this chat's and Send waits for it
  // (run-registry.js, composer-drafts.js).
  it("is announced to the registry before it loads, and taken back when it cannot be opened", async () => {
    const { open, win, drawn } = harness({ a: [full, full], b: [] });
    const said = [];
    Object.assign(win.App.runRegistry, { beginOpening: id => said.push(`opening ${id}`), failOpening: () => said.push("failed") });
    win.App.showPopup = vi.fn();
    await open("a");
    expect(said).toEqual(["opening a"]);
    // Back at once from the view cache: nothing to wait for.
    await open("a");
    expect(said).toEqual(["opening a"]);
    await open("b");
    expect(said).toEqual(["opening a", "opening b", "failed"]);
    expect(win.App.showPopup).toHaveBeenCalledWith("This chat couldn’t be opened. Try again.", again);
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});

describe("a chat that only the missing network kept closed", () => {
  // The line over the field as notices.js keeps it, the real kinds of failure.
  function cut(views = { a: [] }) {
    const made = harness(views);
    const on = target => { const heard = new Map(); return Object.assign(target, {
      addEventListener: (type, run) => heard.set(type, run), removeEventListener: (type, run) => { if (heard.get(type) === run) heard.delete(type); },
      fire: type => heard.get(type)?.(), heard }); };
    on(made.win); on(made.document);
    const field = on({});
    made.document.getElementById = id => (id === "questionInput" ? field : { getAnimations: () => [] });
    const lines = [];
    made.win.App.userError = error => error.message;
    made.win.App.userError.kind = error => (error instanceof TypeError ? "unreachable" : "message");
    made.win.App.showPopup = vi.fn((message, options) => {
      const line = { message, options, gone: false, dismiss() { if (line.gone) return; line.gone = true; options.onExpire?.(); } };
      lines.push(line);
      return line;
    });
    const load = made.loadBookmarkView.getMockImplementation();
    const net = { up: false };
    made.loadBookmarkView.mockImplementation(async id => { if (!net.up) throw new TypeError("Failed to fetch"); return load(id); });
    return { ...made, field, lines, net };
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it.each(["online", "no event", "no event, after a minute"])("opens by itself once it is back (%s), and the line goes", async way => {
    vi.useFakeTimers();
    try {
      const { open, win, drawn, lines, net, loadBookmarkView } = cut({ a: [full, full] });
      expect(await open("a")).toBe(false);
      expect(lines.map(line => [line.message, line.options.duration])).toEqual([["No connection. This chat opens by itself as soon as it’s back.", Infinity]]);
      await vi.advanceTimersByTimeAsync(3500);
      // Asked unseen: no second line, nothing drawn.
      expect(loadBookmarkView.mock.calls.length).toBeGreaterThan(2);
      expect([lines.length, lines[0].gone, drawn.mock.calls.length]).toEqual([1, false, 0]);
      if (way.endsWith("minute")) await vi.advanceTimersByTimeAsync(60000);
      net.up = true;
      if (way === "online") { win.fire("online"); await flush(); } else await vi.advanceTimersByTimeAsync(3000);
      expect(drawn.mock.calls.map(call => call[0].id)).toEqual(["a"]);
      expect([lines.length, lines[0].gone, win.heard.size]).toEqual([1, true, 0]);
    } finally { vi.useRealTimers(); }
  });

  it("shows no loading lines where the device itself knows that it is offline, but what it has still opens", async () => {
    vi.useFakeTimers();
    try {
      const { open, win, page, lines, net, loadBookmarkView, drawn, cache } = cut({ a: [full], b: [other] });
      win.navigator = { onLine: false };
      cache.set("b", other);
      expect(await open("a")).toBe(false);
      expect(page.log.filter(entry => entry.startsWith("skeleton"))).toEqual([]);
      expect([lines.length, loadBookmarkView.mock.calls.length]).toEqual([1, 0]);
      await open("b");
      expect(drawn.mock.calls.map(call => call[0].id)).toEqual(["b"]);
      net.up = true;
    } finally { vi.useRealTimers(); }
  });

  it.each(["writes", "closes the line", "chooses another chat"])("stays away from whoever %s meanwhile", async what => {
    vi.useFakeTimers();
    try {
      const { open, win, field, drawn, lines, net } = cut({ a: [full], b: [other, other] });
      await open("a");
      if (what === "writes") field.fire("input");
      if (what === "closes the line") lines[0].dismiss();
      net.up = true;
      if (what === "chooses another chat") await open("b");
      expect(lines[0].gone).toBe(true);
      win.fire("online");
      await vi.advanceTimersByTimeAsync(20000);
      expect(drawn.mock.calls.map(call => call[0].id)).toEqual(what === "chooses another chat" ? ["b"] : []);
    } finally { vi.useRealTimers(); }
  });

  it("says why when it is refused after all, and asks nothing from a hidden page", async () => {
    vi.useFakeTimers();
    try {
      const { open, document, lines, loadBookmarkView } = cut();
      await open("a");
      document.hidden = true;
      const asked = loadBookmarkView.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60000);
      expect(loadBookmarkView).toHaveBeenCalledTimes(asked);
      loadBookmarkView.mockImplementation(async () => { throw new Error("Log in again to go on."); });
      document.hidden = false;
      document.fire("visibilitychange");
      await flush();
      expect(lines.map(line => [line.message, line.gone])).toEqual([["No connection. This chat opens by itself as soon as it’s back.", true], ["Log in again to go on.", false]]);
    } finally { vi.useRealTimers(); }
  });
});

describe("a chat that does not open in the iPhone app", () => {
  async function fail({ from, tab = "chat" }) {
    const { open, win, page, document, loadBookmarkView } = harness({ a: [] });
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    if (from === "history") page.menu = true;
    if (from === "watches") document.body = { classList: { contains: cls => cls === "is-watch-view" } };
    const reach = vi.fn();
    Object.assign(win.App, { showPopup: vi.fn(), nativeNavigation: { current: () => tab, reach } });
    loadBookmarkView.mockRejectedValue(new Error("nope"));
    const opening = open("a");
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve)); page.frames.splice(0).forEach(run => run()); }
    expect(await opening).toBe(false);
    return { reach, loadBookmarkView, popup: win.App.showPopup };
  }

  it.each(["history", "watches"])("leads back to the list it was chosen in (%s), and can be tried again there", async from => {
    const { reach, popup, loadBookmarkView } = await fail({ from });
    expect(reach.mock.calls).toEqual([[from]]);
    const tried = loadBookmarkView.mock.calls.length;
    popup.mock.calls[0][1].action.onAction();
    await new Promise(resolve => setTimeout(resolve));
    expect(loadBookmarkView.mock.calls.length).toBeGreaterThan(tried);
  });

  it("does not take a person away who went on to another tab", async () => {
    expect((await fail({ from: "history", tab: "profile" })).reach).not.toHaveBeenCalled();
  });
});

describe("a chat asked for before it is opened", () => {
  it("is on its way from the press on, and asked for once", async () => {
    const { press, open, loadBookmarkView, drawn } = harness({ a: [full] });
    press("a");
    expect(loadBookmarkView).toHaveBeenCalledTimes(1);
    expect(drawn).not.toHaveBeenCalled();
    await open("a");
    expect(loadBookmarkView).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveBeenCalledTimes(1);
    // On screen, or shown a moment ago: a press asks for nothing.
    press("a");
    expect(loadBookmarkView).toHaveBeenCalledTimes(1);
  });

  it("is asked for anew when the press led nowhere or its request failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { press, open, loadBookmarkView, details, drawn } = harness({ a: [full, full], b: [other] });
      press("a");
      details.set("a", full.bookmark);
      vi.setSystemTime(Date.now() + 60000);
      await open("a");
      expect(loadBookmarkView).toHaveBeenCalledTimes(2);
      expect(details.has("a")).toBe(false);
      loadBookmarkView.mockImplementationOnce(async () => { throw new Error("offline"); });
      press("b");
      await open("b");
      expect(drawn).toHaveBeenCalledTimes(2);
      expect(drawn.mock.calls[1][0].id).toBe("b");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is asked for by a mouse on its row, not by a finger, a selection or the row's menu", () => {
    const { window } = new JSDOM(`<div id="bookmarksContainer">
      <div class="bookmark" data-id="a"><p>A</p><button class="bookmark-menu-button"></button></div>
      <div class="bookmark run-entry" data-id="b"><p>B</p></div></div>`);
    const ahead = vi.fn();
    window.App = {};
    Function("window", "document", "loadBookmarkAhead", slice("function openableRow(", 'document.addEventListener("click"'))(
      window, window.document, ahead);
    const press = (selector, init = {}) => {
      const event = new window.MouseEvent("pointerdown", { bubbles: true, button: 0, ...init });
      Object.defineProperty(event, "pointerType", { value: init.type || "mouse" });
      window.document.querySelector(selector).dispatchEvent(event);
    };
    press("[data-id=a] p", { type: "touch" });
    press("[data-id=a] p", { button: 2 });
    press("[data-id=a] p", { metaKey: true });
    press("[data-id=a] button");
    press("[data-id=b] p");
    window.App.chatSelect = { active: () => true };
    press("[data-id=a] p");
    expect(ahead).not.toHaveBeenCalled();
    window.App.chatSelect = { active: () => false };
    press("[data-id=a] p");
    expect(ahead.mock.calls).toEqual([["a"]]);
  });

  it("is there at once when a task on the computer ended in it", async () => {
    const { keepAhead, open, cache, drawn, loadBookmarkView } = harness({ a: [full, full], b: [other] });
    await keepAhead("a");
    expect(cache.get("a")).toBe(full);
    expect(drawn).not.toHaveBeenCalled();
    await open("a");
    expect(drawn).toHaveBeenCalledTimes(1);
    // On screen it shows its own end: nothing is fetched beside it.
    await keepAhead("a");
    expect(loadBookmarkView).toHaveBeenCalledTimes(2);
  });
});

describe("a chat from the view cache chosen in the phone menu", () => {
  // Both seen a moment ago, `b` on screen, the menu open over it.
  async function overB() {
    const app = harness({ a: [full, full, full], b: [other, other, other] });
    await app.open("a");
    await app.open("b");
    app.page.menu = true;
    app.page.log.length = 0;
    return app;
  }
  async function paint(page) {
    for (const run of page.frames.splice(0)) run();
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  it("marks the row, builds the chat under the menu and only then lets it leave", async () => {
    const { open, page } = await overB();
    const opened = open("a");
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(page.log).toEqual(["row a"]);
    await paint(page);
    await opened;
    expect(page.log).toEqual(["row a", "chat a", "menu closes", "arrives"]);
    expect(page.opening).toBe(false);
  });

  it.each(["memory", "store", "network"])("starts the iPhone slide into the chosen chat before rendering from %s", async source => {
    const { open, win, page, document, cache } = await overB();
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    win.App.runRegistry.beginOpening = id => page.log.push("opening " + id);
    let resolve;
    win.App.keptChats = { view: () => new Promise(done => { resolve = done; }), keep: vi.fn() };
    if (source !== "memory") cache.delete("a");
    // Held at its start until the page behind the list is painted.
    const slide = page.slide = { transitionProperty: "transform", playState: "running", currentTime: 0,
      effect: { getTiming: () => ({ delay: 40 }) }, ready: Promise.resolve(),
      pause() { this.playState = "paused"; }, play() { this.playState = "running"; } };
    const opened = open("a");
    expect(page.log).toEqual(["opening a", "skeleton a", "menu closes"]);
    await paint(page);
    expect(slide.playState).toBe("paused");
    await paint(page);
    expect(slide).toMatchObject({ playState: "running", currentTime: 40 });
    // The chat is built once it runs.
    expect(page.log).toHaveLength(3);
    await paint(page);
    if (source !== "memory") resolve(source === "store" ? full : null);
    await opened;
    expect(page.log).toEqual(["opening a", "skeleton a", "menu closes", "chat a", "arrives after lines"]);
    expect(page.opening).toBe(false);
  });

  // "native-chat" is away while Scheduled, Tasks or Projects stand behind History.
  it.each([[true, "paused"], [false, "running"]])("holds the slide of the app also from a page without its field (%s)", async (available, state) => {
    const { open, win, page, document } = await overB();
    document.documentElement = { classList: { contains: cls => cls === "native-tabs-ready" } };
    win.App.nativeChat = { available: () => available };
    const slide = page.slide = { transitionProperty: "transform", playState: "running", currentTime: 0,
      effect: { getTiming: () => ({ delay: 0 }) }, ready: Promise.resolve(),
      pause() { this.playState = "paused"; }, play() { this.playState = "running"; } };
    const opened = open("a");
    await paint(page);
    expect(slide.playState).toBe(state);
    for (let frame = 0; frame < 3; frame += 1) await paint(page);
    await opened;
    expect(page.log).toContain("chat a");
  });

  it("leaves an iPhone slide alone that was taken back before the first frame", async () => {
    const { open, page, document } = await overB();
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    const play = vi.fn();
    page.slide = { transitionProperty: "transform", playState: "running", pause() {}, play };
    const opened = open("a");
    page.slide.playState = "idle";
    await paint(page);
    await paint(page);
    await opened;
    expect(play).not.toHaveBeenCalled();
    expect(page.log).toContain("chat a");
  });

  it("keeps a second choice ahead of the iPhone drawer's first frame", async () => {
    const { open, page, document } = await overB();
    document.documentElement = { classList: { contains: cls => cls === "native-chat" } };
    const first = open("a");
    const second = open("b");
    await paint(page);
    await paint(page);
    expect(await first).toBeUndefined();
    await second;
    expect(page.log.filter(entry => entry.startsWith("chat"))).toEqual(["chat b"]);
  });

  it("lets the menu leave at once for a chat that has to be fetched", async () => {
    const { open, page, cache } = await overB();
    cache.delete("a");
    await open("a");
    expect(page.log).toEqual(["row a", "skeleton a", "menu closes", "chat a", "arrives after lines"]);
  });

  it("lets the menu leave for the chat that stands there already", async () => {
    const { open, page } = await overB();
    await open("b");
    expect(page.menu).toBe(false);
  });

  it("keeps the chat on screen when a second tap asks for it before that frame", async () => {
    const { open, page } = await overB();
    const first = open("a");
    const second = open("b");
    await paint(page);
    await Promise.all([first, second]);
    expect(page.log.filter(entry => entry.startsWith("chat"))).toEqual([]);
    expect(page.log.filter(entry => entry.startsWith("row")).at(-1)).toBe("row b");
    expect(page.menu).toBe(false);
  });

  it("waits for nothing without the menu, on a wide window or in a hidden page", async () => {
    for (const change of [app => { app.page.menu = false; }, app => { app.win.innerWidth = 1400; }]) {
      const app = await overB();
      change(app);
      app.page.log.length = 0;
      const opened = app.open("a");
      expect(app.page.log).toContain("chat a");
      expect(app.page.log).not.toContain("skeleton a");
      await opened;
    }
    // No frame comes in a hidden page; the chat stands there all the same.
    const app = await overB();
    app.document.hidden = true;
    await app.open("a");
    expect(app.page.frames).toHaveLength(0);
    expect(app.page.log).toContain("chat a");
  });
});

describe("a renamed chat (bug hunt 2026-11-04)", () => {
  it("keeps its view and takes the new name, instead of loading again over a typed follow-up", async () => {
    const renamed = { ...full, bookmark: { ...full.bookmark, title: "Renamed", title_source: "user" } };
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ bookmark: { id: "a", title: "Renamed" } }) }));
    const { open, rename, drawn, cache, details } = harness({ a: [full, renamed] }, { fetch });
    await open("a");
    details.set("a", { ...full.bookmark });
    await rename("a", "Renamed");

    expect(fetch).toHaveBeenCalledWith("/bookmarks/a/title", expect.objectContaining({ method: "PATCH" }));
    expect(cache.get("a").bookmark.title).toBe("Renamed");
    expect(details.get("a").title).toBe("Renamed");
    // Its row clicked again: the chat on screen stays as it is.
    await open("a");
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});

describe("a chat deleted while it still loads (bug hunt 2026-11-04)", () => {
  it("does not open under Chat deleted, and Undo opens it again", async () => {
    const dom = new JSDOM(`<div id="bookmarksContainer"><div class="bookmark" data-id="y"></div></div><div class="container"></div>`);
    const { document } = dom.window;
    const notices = [];
    const runRegistry = registryDouble();
    const { clearVisible } = runRegistry;
    const win = { App: { chatScroll: {}, watch: {}, runRegistry,
      undoNotice: { show: notice => { notices.push(notice); return notice; } } } };
    const drawn = vi.fn();
    const pending = [];
    const loadBookmarkView = vi.fn(() => new Promise(resolve => pending.push(resolve)));
    const deleteBookmark = vi.fn();
    Function("window", "document", "auth", "authState", "bookmarkWriteAllowed", "syncActiveBookmark",
      "isCurrentAuthenticatedUser", "chatArrives", "hideChatOpening", "showChatOpening", "loadSingleBookmarkUI",
      "bookmarkViewCache", "BOOKMARK_VIEW_CACHE_SIZE", "bookmarkDetailCache", "activeBookmarkId",
      "trackAppEvent", "loadBookmarkView", "openedBookmarkId", "console",
      "undoableBookmarkDeletes", "collapseBookmarkRow", "expandBookmarkRow", "BOOKMARK_UNDO_MS", "deleteBookmark",
      "bookmarkAhead", "BOOKMARK_AHEAD_MS", "bookmarkChanges", "sessionUid",
      `${slice("function giveViewBack(", "// Detail and transcript of one chat")}
      ${slice("function bookmarkChangesOf(", "window.loadAllBookmarkMetadata")}
      ${slice("function leaveDeletedChat(", "// Settles every deletion")}
      window.deleteBookmarkWithUndo = deleteBookmarkWithUndo;`)(
      win, document, { currentUser: { uid: "owner" } }, { generation: 1 }, () => true, () => {},
      // The chat on screen before stays the selected one until the new one is drawn.
      () => true, () => () => {}, () => {}, () => ({}), drawn, new Map(), 10, new Map(), () => "x",
      () => {}, loadBookmarkView, null, { warn() {}, error() {} },
      new Map(), () => {}, () => {}, 5000, deleteBookmark, null, 5000, new Map(), () => "owner");
    const row = document.querySelector(".bookmark");

    const opening = win.openBookmark("y");
    expect(row.classList.contains("is-loading")).toBe(true);
    win.deleteBookmarkWithUndo("y");
    // Left like an open chat: the view goes back to the start.
    expect(clearVisible).toHaveBeenCalledTimes(1);
    expect(document.body.classList.contains("is-hero")).toBe(true);
    pending[0](full);
    await opening;
    expect(drawn).not.toHaveBeenCalled();

    notices[0].onAction();
    expect(loadBookmarkView).toHaveBeenCalledTimes(2);
    pending[1](full);
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledTimes(1));
    expect(deleteBookmark).not.toHaveBeenCalled();
  });
});

describe("a chat this browser may have from last time", () => {
  it("marks its row in the click, before the browser's store answers", async () => {
    const { open, win, page } = harness({ a: [full] });
    let answer;
    win.App.keptChats = { view: () => new Promise(resolve => { answer = resolve; }) };
    const opening = open("a");
    expect(page.log).toEqual(["row a"]);
    answer(null);
    await opening;
    expect(page.log).toEqual(["row a", "row a", "skeleton a", "chat a", "arrives after lines"]);
  });
});

describe("the detail of a chat asked for twice", () => {
  it.each([["the older answer first", [0, 1]], ["the newer answer first", [1, 0]]])("is kept as the later request saw it, %s", async (_, order) => {
    const answers = [];
    const cache = new Map();
    const load = Function("window", "auth", "authState", "isCurrentAuthenticatedUser", "bookmarkChangesOf", "bookmarkDetailCache", "fetch",
      `let bookmarkAsks = 0, bookmarkDetailAsked = 0; const inTime = async (ask, read) => read(await ask()); ${slice("async function loadBookmarkDetail(", "// The chat on screen is marked in the list")} return loadBookmarkDetail;`)(
      { App: {} }, { currentUser: { uid: "owner", getIdToken: async () => "token" } }, { generation: 1 }, () => true, () => 0, cache,
      () => new Promise(resolve => answers.push(title => resolve({ ok: true, json: async () => ({ bookmark: { title } }) }))));
    const both = [load("a"), load("a")];
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    for (const which of order) {
      answers[which](["old", "new"][which]);
      await both[which];
    }
    expect(cache.get("a")).toEqual({ title: "new" });
  });
});

describe("the chat drawn again from the turns this page has", () => {
  function restore({ details = new Map(), plan = null, load = async () => { throw new TypeError("Failed to fetch"); } } = {}) {
    const drawn = vi.fn(), asked = vi.fn(load);
    const win = { App: { runRegistry: registryDouble(), connect: { chat: () => plan } }, bookmarksData: [{ id: "b1", title: "Its title" }] };
    const method = slice("async restore(basis) {", "\n  },");
    const run = Function("window", "bookmarkDetailCache", "loadBookmarkDetail", "loadSingleBookmarkUI", "sessionUid", `return ({ ${method}\n  } }).restore;`)(
      win, details, asked, drawn, () => "owner");
    return { run, drawn, asked };
  }
  const basis = { bookmarkId: "b1", chatId: "c1", historyTurns: [{ id: "t1" }], currentTurn: { id: "t2" } };

  it("asks nobody for a chat of consens: a message waits because nobody answers", async () => {
    const { run, drawn, asked } = restore();
    await run(basis);
    expect(asked).not.toHaveBeenCalled();
    expect(drawn).toHaveBeenCalledWith({ id: "b1", title: "Its title", chat_id: "c1", mode: "Agent" }, [{ id: "t1" }, { id: "t2" }], { unasked: true });
  });

  it("draws a chat of the computer too when that cannot say anything", async () => {
    const { run, drawn } = restore({ plan: { id: "c1" } });
    await run(basis);
    expect(drawn.mock.calls[0][0]).toMatchObject({ id: "b1", chat_id: "c1" });
  });
});

describe("how a chat arrives in the iPhone app", () => {
  // Three turns: one above the screen, one across it, one below.
  function arrival({ reduced = false, faded = false, app = true, lines = true } = {}) {
    const dom = new JSDOM(`<html class="${app ? "native-chat" : ""}"><body class="chat-opening"><div class="container">
      ${lines ? '<div class="thread-opening"><div class="answer-skeleton"></div></div>' : ""}
      <div id="threadHistory"><div class="thread-history-turn" data-at="-900,300"><p data-at="-900,300"></p></div>
        <div class="thread-history-turn" data-at="100,2000"><p class="ask" data-at="100,60"></p>
          <div class="answer" data-at="180,1900"><p class="first" data-at="180,200"></p><p class="below" data-at="1200,200"></p></div></div>
        <div class="thread-history-turn" data-at="2200,300"><p data-at="2200,300"></p></div></div></div></body></html>`);
    const { window } = dom;
    const moves = [];
    window.innerHeight = 800;
    window.Element.prototype.getBoundingClientRect = function () {
      const [top, height] = (this.dataset.at || "120,80").split(",").map(Number);
      return { left: 16, width: 358, top, height, bottom: top + height };
    };
    window.Element.prototype.animate = function (frames, timing) {
      const move = { node: this, frames, timing, held: false, pause() { this.held = true; }, play() { this.held = false; }, finished: new Promise(done => { this.done = done; }) };
      moves.push(move);
      return move;
    };
    window.App = { motion: { reduced: () => reduced, ms: name => name, ease: name => name } };
    let painted;
    const nextPaint = () => new Promise(resolve => { painted = resolve; });
    const chatArrives = Function("window", "document", "getComputedStyle", "nextPaint",
      `${slice("function inNativeChat(", "// Once History is on its way out.")} ${slice("function chatArrives(", "function hideChatOpening(")} return chatArrives;`)(
      window, window.document, () => ({ opacity: faded ? "0" : "1" }), nextPaint);
    return { chatArrives, moves, document: window.document, paint: async () => { painted?.(); await Promise.resolve(); await Promise.resolve(); } };
  }

  it("moves only what the screen shows, paragraph by paragraph, and not before it is painted", async () => {
    const { chatArrives, moves, document, paint } = arrival();
    chatArrives()();
    const [gone, ...parts] = moves;
    expect(gone.node.className).toContain("answer-skeleton");
    expect(parts.map(part => part.node.className)).toEqual(["ask", "first"]);
    expect(parts.every(part => part.held)).toBe(true);
    expect(parts[0].frames.translate).toEqual(["0 14px", "0 0"]);
    await paint();
    expect(parts.every(part => !part.held)).toBe(true);
    // The loading lines leave the page with their fade.
    gone.node.done();
    await new Promise(resolve => setTimeout(resolve));
    expect(document.querySelector(".answer-skeleton")).toBeNull();
  });

  it("only fades in when nobody saw loading lines", () => {
    const { chatArrives, moves } = arrival({ faded: true });
    chatArrives()();
    expect(moves.map(move => move.node.className)).toEqual(["ask", "first"]);
    expect(moves[0].frames).toEqual({ opacity: [0, 1] });
  });

  it.each([{ reduced: true }, { app: false }, { lines: false }])("moves nothing with %j", options => {
    const { chatArrives, moves } = arrival(options);
    chatArrives()();
    expect(moves).toEqual([]);
  });
});
