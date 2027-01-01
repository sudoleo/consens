import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

// From the first script to the account's chats (firebase.js): what is asked
// for side by side, and that nothing of it outlives the account it was asked
// for. The parts are cut out of firebase.js, an ES module with Firebase
// imports, and run against stand-ins.
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

function slice(start, end) {
  const from = FIREBASE.indexOf(start);
  const to = FIREBASE.indexOf(end, from);
  expect(from, start).toBeGreaterThan(-1);
  expect(to, end).toBeGreaterThan(from);
  return FIREBASE.slice(from, to);
}

const turn = () => new Promise(resolve => setTimeout(resolve, 5));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe("starting Firebase", () => {
  function start(native) {
    const used = [];
    Function("window", "initializeApp", "getAuth", "initializeAuth",
      "browserLocalPersistence", "indexedDBLocalPersistence", "browserSessionPersistence",
      slice("const app = initializeApp(", "function trackAppEvent("))(
      { App: { native } }, () => "app",
      (...args) => { used.push(["getAuth", ...args]); return {}; },
      (...args) => { used.push(["initializeAuth", ...args]); return {}; },
      "localStorage", "IndexedDB", "sessionStorage");
    return used;
  }

  it("leaves the pop-up resolver out in the iPhone app and still searches every storage", () => {
    // No popupRedirectResolver: the SDK waits for its iframe otherwise.
    expect(start({ can: () => true })).toEqual([
      ["initializeAuth", "app", { persistence: ["localStorage", "IndexedDB", "sessionStorage"] }],
    ]);
  });

  it("keeps it in a browser, which signs in with a pop-up", () => {
    expect(start(null)).toEqual([["getAuth", "app"]]);
  });
});

describe("a signed-in start", () => {
  // Every request waits until the test answers it.
  async function page({ expectsAgent = true, expectedUid, wait = turn, keptPlanChats = false } = {}) {
    const { window, document } = loadScripts(["static/js/request-deadline.js", "static/js/auth-session-state.js"], {
      before(win) {
        if (expectedUid) win.App = { expectedSession: () => ({ verified: true, uid: expectedUid }) };
      },
      body: '<div id="bookmarksContainer"><div class="bookmarks-skeleton"></div></div>',
    });
    if (document.readyState !== "complete") await new Promise(resolve => window.addEventListener("load", resolve));
    // The deferred app bundle has not run yet; startApp() is DOMContentLoaded.
    Object.defineProperty(document, "readyState", { value: "interactive", configurable: true });
    Object.assign(window.App, {
      state: { set() {} }, chatList: { sync() {} }, expectsAgent: () => expectsAgent,
      userSettings: { start() {}, stop() {} },
    });
    const requests = [];
    const fetch = vi.fn((url, options = {}) => new Promise((resolve, reject) => {
      const token = options.headers?.Authorization || JSON.parse(options.body || "{}").id_token || "";
      requests.push({ url, token: token.replace("Bearer ", ""), answer: resolve, fail: reject });
    }));
    const auth = { currentUser: null };
    const calls = { errors: 0, followed: [] };
    const signIn = Function("window", "document", "fetch", "auth", "calls", "console", "localStorage", `
      const SIGNED_IN_RETURN = "";
      const keptPlanChats = ${keptPlanChats};
      const bookmarksInChange = new Map();
      let handler;
      const onIdTokenChanged = (_auth, callback) => { handler = callback; };
      const nothing = () => {};
      const resetLoadedRunAfterLogout = nothing, clearLocalProviderKeys = nothing, forgetStored = nothing,
        clearAccountMenuDocumentListener = nothing, setBookmarksAccess = nothing, closeAuthModal = nothing,
        hideEmailVerificationGate = nothing, trackAppEvent = nothing, publishAuthState = nothing,
        saveKeptBookmarks = nothing, restoreRegistryRunRows = nothing, renderBookmarksLoadMore = nothing,
        syncActiveBookmark = nothing, followAccount = uid => { calls.followed.push(uid); };
      const endedSession = { onPurpose: () => true, note: nothing, signedIn: nothing };
      const renderBookmarksLoadError = () => { calls.errors += 1; };
      const upsertBookmarkMeta = item => {
        const row = document.createElement("div");
        row.className = "bookmark";
        row.textContent = item.id;
        document.getElementById("bookmarksContainer").append(row);
      };
      ${slice("let bookmarksLoaded = false;", "let accountMenuDocumentClickHandler")}
      ${slice("function setActiveAuthIdentity(", "function setBookmarksAccess(")}
      ${slice("function clearAuthenticatedUiState()", "// A status check that fails for a moment")}
      ${slice("const STATUS_RETRY_MS", "async function fetchUsageData(")}
      ${slice("const BOOKMARK_MIN_NEW_ROWS", "// The first page takes over from the placeholder in place")}
      const revealLoadedBookmarks = (container, skeleton) => skeleton?.remove();
      const fetchUsageData = nothing;
      return user => handler(user);
    `)(window, document, fetch, auth, calls, { error() {}, warn() {} }, window.localStorage);
    return {
      window, calls, requests,
      async become(uid) {
        auth.currentUser = uid ? { uid, emailVerified: true, getIdToken: async () => `token-${uid}` } : null;
        // The account menu that follows the list is not part of this page.
        signIn(auth.currentUser).catch(() => {});
        await wait();
      },
      async startApp() {
        document.dispatchEvent(new window.Event("DOMContentLoaded"));
        await wait();
      },
      sent: url => requests.filter(request => request.url === url),
      rows: () => [...document.querySelectorAll(".bookmark")].map(row => row.textContent),
      skeleton: () => Boolean(document.querySelector(".bookmarks-skeleton")),
    };
  }
  const LIST = "/bookmarks?limit=35";
  const chats = (...ids) => json(200, { bookmarks: ids.map(id => ({ id })), next_cursor: null, projects: [] });

  it("clears the expected account's rows before the actual account's requests return", async () => {
    const app = await page({ expectedUid: "a" });
    app.window.document.getElementById("bookmarksContainer").innerHTML = '<div class="bookmark">private</div>';
    await app.become("b");
    expect(app.rows()).toEqual([]);
    expect(app.sent(LIST)[0].token).toBe("token-b");
  });

  it("asks for the chats beside the status and the registration check", async () => {
    const app = await page();
    await app.become("a");
    // Nothing has been answered yet.
    expect(app.requests.map(request => request.url).sort())
      .toEqual(["/agent/models", LIST, "/confirm-registration", "/user_status"].sort());
    expect(app.requests.every(request => request.token === "token-a")).toBe(true);
  });

  it("draws ordinary rows without waiting for app.js", async () => {
    const app = await page();
    await app.become("a");
    app.sent(LIST)[0].answer(chats("a1", "a2"));
    await turn();
    expect(app.rows()).toEqual(["a1", "a2"]);
    expect(app.skeleton()).toBe(false);
    await app.startApp();
    expect(app.rows()).toEqual(["a1", "a2"]);
    expect(app.skeleton()).toBe(false);
    // One request, also after the other answers.
    app.sent("/user_status")[0].answer(json(503, {}));
    app.sent("/confirm-registration")[0].answer(json(200, {}));
    await turn();
    expect(app.sent(LIST)).toHaveLength(1);
  });

  it.each([
    ["a project", { projects: [{ id: "p" }] }],
    ["an inbox", { inbox: [] }],
    ["a plan chat in a project", { plan_chats: { pc_1: "p" } }],
    ["a kept plan chat", {}, true],
  ])("waits for the renderer with %s", async (_, extra, keptPlanChats = false) => {
    const app = await page({ keptPlanChats });
    await app.become("a");
    app.sent(LIST)[0].answer(json(200, { bookmarks: [{ id: "a1" }], ...extra }));
    await turn();
    expect(app.rows()).toEqual([]);
    expect(app.skeleton()).toBe(true);
    await app.startApp();
    expect(app.rows()).toEqual(["a1"]);
    expect(app.sent(LIST)).toHaveLength(1);
  });

  it("says that they could not be loaded, once the app has started", async () => {
    const app = await page();
    await app.become("a");
    app.sent(LIST)[0].fail(new TypeError("Failed to fetch"));
    await turn();
    expect(app.calls.errors).toBe(0);
    await app.startApp();
    expect(app.calls.errors).toBe(1);
  });

  it("brings the chats back by itself, and leaves the error alone until they are there", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const app = await page({ wait: () => vi.advanceTimersByTimeAsync(5) });
      await app.startApp();
      await app.become("a");
      app.sent(LIST)[0].answer(json(503, {}));
      await vi.advanceTimersByTimeAsync(5);
      expect(app.calls.errors).toBe(1);
      await vi.advanceTimersByTimeAsync(2100);
      expect(app.sent(LIST)).toHaveLength(2);
      app.sent(LIST)[1].fail(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(5100);
      expect([app.calls.errors, app.calls.followed]).toEqual([1, []]);
      app.sent(LIST)[2].answer(chats("a1"));
      await vi.advanceTimersByTimeAsync(120000);
      // From then on it hears of the other devices, as after a start without trouble.
      expect(app.calls.followed).toEqual(["a"]);
      expect(app.rows()).toEqual(["a1"]);
      expect(app.sent(LIST)).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it("says whether the account or the connection kept it from starting", async () => {
    const app = await page();
    await app.startApp();
    app.window.App.userError = { kind: error => (error?.message === "Failed to fetch" ? "unreachable" : "unknown") };
    await app.become("a");
    app.sent("/user_status")[0].fail(new TypeError("Failed to fetch"));
    await vi.waitFor(() => expect(app.window.App.agentAccessCheck).toMatchObject({ uid: "a", failed: true, network: true }));
  });

  it("does not wait for a connection that went quiet", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const app = await page({ wait: () => vi.advanceTimersByTimeAsync(5) });
      await app.startApp();
      await app.become("a");
      await vi.advanceTimersByTimeAsync(29000);
      expect(app.sent("/user_status")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(4000);
      expect(app.window.App.agentAccessCheck).toMatchObject({ uid: "a", failed: true, network: false });
      expect(app.calls.errors).toBe(1);
      expect(app.sent("/user_status")).toHaveLength(2);
      expect(app.sent(LIST)).toHaveLength(2);
      app.sent(LIST)[1].answer(chats("a1"));
      await vi.advanceTimersByTimeAsync(5);
      expect(app.rows()).toEqual(["a1"]);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["answers late", request => request.answer(chats("a1"))],
    ["fails late", request => request.fail(new TypeError("Failed to fetch"))],
  ])("never shows the list of an account that is gone: it %s", async (_, settle) => {
    for (const started of [false, true]) {
      const app = await page();
      if (started) await app.startApp();
      await app.become("a");
      const [first] = app.sent(LIST);
      await app.become("b");
      const second = app.sent(LIST).find(request => request.token === "token-b");
      if (!started) await app.startApp();
      settle(first);
      await turn();
      expect(app.rows()).toEqual([]);
      second.answer(chats("b1"));
      await turn();
      expect(app.rows()).toEqual(["b1"]);
      expect(app.calls.errors).toBe(0);
    }
  });

  it("shows nothing after a sign-out, and asks again for the same person's next sign-in", async () => {
    const app = await page();
    await app.become("a");
    const [first] = app.sent(LIST);
    first.answer(chats("before"));
    await app.become(null);
    await app.startApp();
    expect(app.rows()).toEqual([]);
    await app.become("a");
    const second = app.sent(LIST)[1];
    second.answer(chats("after"));
    await turn();
    expect(app.rows()).toEqual(["after"]);
    expect(app.calls.errors).toBe(0);
  });

  it("asks for the Agent's models only where Agent opens, and drops them with the account", async () => {
    const compare = await page({ expectsAgent: false });
    await compare.become("a");
    expect(compare.sent("/agent/models")).toHaveLength(0);

    const app = await page();
    await app.become("a");
    expect(app.window.App.earlyAgentModels.user.uid).toBe("a");
    await app.become(null);
    expect(app.window.App.earlyAgentModels).toBe(null);
  });
});

describe("the connections to Firebase", () => {
  const origins = document => [...document.querySelectorAll('link[rel="preconnect"]')].map(link => [link.href, link.crossOrigin]);

  it("open with the page where a sign-in is expected, and not for a guest", () => {
    const signedIn = loadScripts(["static/js/app-bootstrap.js"], {
      before(window) { window.localStorage.setItem("id_token", "cached-token"); },
    });
    expect(origins(signedIn.document)).toEqual([
      ["https://identitytoolkit.googleapis.com/", "anonymous"],
      ["https://securetoken.googleapis.com/", "anonymous"],
    ]);
    expect(origins(loadScripts(["static/js/app-bootstrap.js"]).document)).toEqual([]);
  });
});
