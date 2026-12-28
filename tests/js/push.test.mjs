import { describe, expect, it, vi } from "vitest";
import { filterRecovery } from "./helpers/pushFilter.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";
import { indexedDb } from "./helpers/pushDb.mjs";

// static/js/push.js beside run-notify.js: signing this browser on and off,
// for whom, and what the service worker finds on the device.
const KEY = "BNbxGYNMhEIi9zrneh7mqKYSxxNkJPRaTeQRQAdSTOLd4yHQbZyVBKHGWmUFFBf_FUHAdJ3UPPSr5sZYrJTn7Qg";
const PREF = "consensio.runNotify.v1", RECORD = "consensio.push.v1";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36";
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

function boot({ key = KEY, uid = "u1", permission = "default", answer = "granted", storage = {}, able = true, native = false, agent = "",
  subscribed = null, answers = {}, chats = [], runs = [], confirm = null } = {}) {
  const calls = { requests: [], subscribed: [], order: [], posted: [], opened: [], toasts: [], notes: [] };
  const idb = indexedDb();
  const listeners = {};
  let hidden = false, selected = "";
  const state = { subscription: subscribed, registration: null };
  const make = (endpoint, used) => ({
    endpoint, options: { applicationServerKey: used },
    toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => { calls.order.push("unsubscribe"); state.subscription = null; return true; },
  });
  const registration = {
    scope: "https://consens.io/app",
    active: { postMessage: message => calls.posted.push(message) },
    pushManager: {
      getSubscription: async () => state.subscription,
      subscribe: async options => {
        if (answers.subscribe) throw answers.subscribe;
        calls.subscribed.push(options);
        state.subscription = make(`https://fcm.googleapis.com/fcm/send/${calls.subscribed.length}`, options.applicationServerKey.buffer);
        return state.subscription;
      },
    },
    getNotifications: async ({ tag }) => calls.notes.filter(note => !tag || note.tag === tag),
    unregister: async () => { calls.order.push("unregister"); state.registration = null; return true; },
  };
  if (subscribed) { state.subscription = make(...subscribed); state.registration = registration; }
  const { window, document } = loadScripts(["static/js/tab-status.js", "static/js/push.js", "static/js/run-notify.js"], {
    body: `<div class="settings-group"><div id="runNotifySetting" data-push-key="${key}" hidden>
      <input type="checkbox" id="runNotifySwitch"><p id="runNotifyPermission"></p></div></div>`,
    before(w) {
      Object.entries(storage).forEach(([name, value]) => w.localStorage.setItem(name, typeof value === "string" ? value : JSON.stringify(value)));
      Object.defineProperty(w, "isSecureContext", { configurable: true, value: true });
      Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
      if (agent) Object.defineProperty(w.navigator, "userAgent", { configurable: true, value: agent });
      w.Notification = class { constructor(title) { calls.notes.push({ title, own: true }); } close() {} };
      w.Notification.permission = permission;
      w.Notification.requestPermission = async () => { w.Notification.permission = answer; return answer; };
      if (able) {
        w.PushManager = class {};
        w.indexedDB = idb;
        Object.defineProperty(w.navigator, "serviceWorker", { configurable: true, value: {
          register: async (url, options) => { calls.order.push(`register ${url} ${options.scope}`); state.registration = registration; return registration; },
          getRegistration: async () => state.registration || undefined,
          get ready() { return Promise.resolve(registration); },
          addEventListener: (name, listener) => { listeners[name] = listener; },
        } });
      }
      w.auth = { currentUser: uid ? { getIdToken: async () => `token-${uid}` } : null };
      w.fetch = async (url, options) => {
        const asked = { method: options.method, url, who: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null };
        calls.requests.push(asked);
        calls.order.push(options.method);
        await confirm?.(w);
        const status = answers[options.method] || (options.method === "DELETE" ? 204 : 200);
        return new Response(status === 204 ? null : JSON.stringify({ id: "f".repeat(64) }), { status });
      };
      w.bookmarksData = chats;
      w.openBookmark = id => { calls.opened.push(id); };
      w.App = {
        native: native || undefined, t: text => text, lang: "de", trackAppEvent() {}, toast: options => calls.toasts.push(options),
        authState: { known: Boolean(uid), uid },
        runRegistry: { list: () => runs, get: id => runs.find(run => run.runId === id) || null, visible: () => null, isVisible: () => false,
          isExecuting: id => runs.find(run => run.runId === id)?.status === "running", getSelectedConversationIdentity: () => ({ bookmarkId: selected }) },
      };
    },
  });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const { App } = window;
  return {
    window, document, App, calls, state, kept: idb.data,
    record: () => JSON.parse(window.localStorage.getItem(RECORD)),
    async flip(checked) {
      const input = document.getElementById("runNotifySwitch");
      input.checked = checked;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settle();
    },
    async account(next) {
      App.authState = { known: true, uid: next };
      window.auth.currentUser = next ? { getIdToken: async () => `token-${next}` } : null;
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: next } }));
      await settle();
    },
    async otherTab(value) {
      window.localStorage.setItem(RECORD, value || "");
      if (!value) window.localStorage.removeItem(RECORD);
      window.dispatchEvent(new window.StorageEvent("storage", { key: RECORD, newValue: value }));
      await settle();
    },
    emit: () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change")),
    said: data => listeners.message({ data }),
    hide(value) { hidden = value; document.dispatchEvent(new window.Event("visibilitychange")); },
    select(id) { selected = id; },
  };
}
const ON = { permission: "granted", storage: { [PREF]: "on" } };
const signedOn = async (options = {}) => { const app = boot({ ...ON, ...options }); await settle(); return app; };

describe("the one switch", () => {
  it("signs the browser on after the click and the browser's yes, never before", async () => {
    const app = boot({ chats: [{ id: "c1", title: "Price of gold", timestamp: "2026-12-01" }] });
    await settle();
    expect(app.calls.order).toEqual([]);
    await app.flip(true);
    expect(app.calls.order).toEqual(["register /push-worker.js /app", "PUT"]);
    expect(app.calls.subscribed[0].userVisibleOnly).toBe(true);
    expect(app.calls.subscribed[0].applicationServerKey).toHaveLength(65);
    expect(app.calls.requests).toEqual([{ method: "PUT", url: "/api/my/push/devices", who: "Bearer token-u1",
      body: { transport: "web", endpoint: "https://fcm.googleapis.com/fcm/send/1", keys: { p256dh: "p", auth: "a" }, over: true } }]);
    expect(app.App.push.active()).toBe(true);
    expect(app.kept.get("titles")).toEqual({ c1: "Price of gold" });
    expect(app.kept.get("lang")).toBe("de");
  });

  it("does nothing after the browser's no", async () => {
    const app = boot({ answer: "denied" });
    await app.flip(true);
    expect(app.calls.order).toEqual([]);
    expect(app.App.push.active()).toBe(false);
  });

  it("takes everything away when it is switched off, a second click changes nothing", async () => {
    const app = await signedOn();
    await app.flip(false);
    await app.flip(false);
    expect(app.calls.requests.slice(1)).toMatchObject([{ method: "DELETE", url: `/api/my/push/devices/${"f".repeat(64)}`, who: "Bearer token-u1" }]);
    expect(app.calls.order.slice(-2)).toEqual(["unsubscribe", "unregister"]);
    expect([app.record(), app.kept.size, app.App.push.active()]).toEqual([null, 0, false]);
  });

  it("a double click ends where the last one left it", async () => {
    const app = await signedOn();
    app.flip(false);
    await app.flip(true);
    await settle();
    expect(app.App.push.active()).toBe(true);
    expect(app.state.subscription).not.toBeNull();
  });
});

describe("where it can be done", () => {
  it.each([["no key on the server", { key: "" }], ["a browser without push, like an iPhone's outside the home screen", { able: false }], ["the iPhone app", { native: true }]])(
    "is not there with %s, and a phone then has no switch", async (_, options) => {
      const app = await signedOn({ ...options, agent: ANDROID });
      expect(app.App.push.supported()).toBe(false);
      expect(app.document.getElementById("runNotifySetting").hidden).toBe(true);
      expect(app.calls.order).toEqual([]);
    });

  it("gives a phone the switch", async () => {
    const app = boot({ agent: ANDROID });
    expect(app.document.getElementById("runNotifySetting").hidden).toBe(false);
    await app.flip(true);
    expect(app.App.push.active()).toBe(true);
  });

  it("shows a phone's switch off while only the browser said yes", async () => {
    const app = boot({ agent: ANDROID, permission: "granted" });
    await settle();
    expect(app.document.getElementById("runNotifySwitch").checked).toBe(false);
    expect(app.calls.order).toEqual([]);
    await app.flip(true);
    expect(app.App.push.active()).toBe(true);
  });

  it("says so when a phone cannot be signed on, while a desktop's open tab goes on alone", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const phone = boot({ agent: ANDROID, answers: { PUT: 503 } });
    await phone.flip(true);
    expect(phone.calls.toasts).toHaveLength(1);
    expect(phone.document.getElementById("runNotifySwitch").checked).toBe(false);
    const desktop = boot({ answers: { subscribe: new Error("no push service") } });
    await desktop.flip(true);
    expect(desktop.calls.toasts).toEqual([]);
    expect([desktop.document.getElementById("runNotifySwitch").checked, desktop.App.push.active()]).toEqual([true, false]);
  });

  it("clears up once the server has no key any more", async () => {
    const app = await signedOn({ key: "", subscribed: ["https://x", null], storage: { [PREF]: "on", [RECORD]: { uid: "u1", id: "1", endpoint: "https://x", at: Date.now() } } });
    expect(app.calls.order).toEqual(["DELETE", "unsubscribe", "unregister"]);
    expect(app.record()).toBeNull();
  });
});

describe("the next pages", () => {
  const record = (more = {}) => ({ uid: "u1", id: "1", endpoint: "https://known", over: true, at: Date.now(), ...more });

  it("ask the server nothing while the entry is fresh", async () => {
    const app = await signedOn({ subscribed: ["https://known", null], storage: { [PREF]: "on", [RECORD]: record() } });
    expect(app.calls.requests).toEqual([]);
    expect(app.App.push.active()).toBe(true);
  });

  it.each([["the entry is a week old", { at: Date.now() - 8 * 86400000 }], ["the browser changed its address", { endpoint: "https://old" }], ["the server does not know that notifications can go again", { over: undefined }]])("tell it again when %s", async (_, more) => {
    const app = await signedOn({ subscribed: ["https://known", null], storage: { [PREF]: "on", [RECORD]: record(more) } });
    expect(app.calls.requests).toMatchObject([{ method: "PUT", body: { endpoint: "https://known" } }]);
  });

  it("sign on anew when the server's key changed", async () => {
    const app = await signedOn({ subscribed: ["https://known", new Uint8Array(65).buffer], storage: { [PREF]: "on", [RECORD]: record() } });
    expect(app.calls.order.slice(0, 2)).toEqual(["register /push-worker.js /app", "unsubscribe"]);
    expect(app.record().endpoint).toBe("https://fcm.googleapis.com/fcm/send/1");
  });
});

describe("whose device it is", () => {
  it("logging out takes this device off while the account can still say so", async () => {
    const app = await signedOn();
    await app.App.push.leave();
    expect(app.calls.requests.at(-1)).toMatchObject({ method: "DELETE", who: "Bearer token-u1" });
    expect([app.kept.size, app.state.subscription, app.record()]).toEqual([0, null, null]);
    await app.account("");
    expect(app.App.push.active()).toBe(false);
  });

  it("logging out works offline: the old address is dead all the same", async () => {
    const app = await signedOn({ answers: { DELETE: 503 } });
    await app.App.push.leave();
    expect([app.kept.size, app.state.subscription]).toEqual([0, null]);
  });

  it("another account gets an address of its own and none of the titles", async () => {
    const chats = [{ id: "c1", title: "Private", timestamp: "2026-12-01" }];
    const app = await signedOn({ chats });
    chats.splice(0, 1, { id: "c2", title: "Mine", timestamp: "2026-12-02" });
    await app.account("u2");
    expect(app.calls.order.slice(-4)).toEqual(["unsubscribe", "unregister", "register /push-worker.js /app", "PUT"]);
    expect(app.calls.requests.at(-1)).toMatchObject({ method: "PUT", who: "Bearer token-u2" });
    expect(app.record().uid).toBe("u2");
    await vi.waitFor(() => expect(app.kept.get("titles")).toEqual({ c2: "Mine" }));
  });

  it("whoever logs out while it signs on leaves nothing behind", async () => {
    const app = boot({ ...ON, confirm: async w => { w.App.authState = { known: true, uid: "" }; } });
    await settle();
    expect([app.record(), app.state.subscription, app.App.push.active()]).toEqual([null, null, false]);
  });

  it("recovers if the network returns before the interrupted first PUT rejects", async () => {
    let first = true;
    const app = boot({ ...ON, confirm: async w => {
      if (!first) return;
      first = false;
      w.dispatchEvent(new w.Event("online"));
      throw new Error("offline");
    } });
    await vi.waitFor(() => expect(app.App.push.active()).toBe(true));
    expect(app.calls.requests.map(r => r.method)).toEqual(["PUT", "PUT"]);
  });

  it("drops a failed first registration when another tab signs out", async () => {
    const answers = { PUT: 503 };
    const app = await signedOn({ answers });
    expect(app.calls.requests).toHaveLength(1);
    await app.otherTab(null);
    answers.PUT = 200;
    app.window.dispatchEvent(new app.window.Event("online"));
    app.hide(true);
    app.hide(false);
    await settle();
    expect(app.calls.requests).toHaveLength(1);
    expect(app.App.push.active()).toBe(false);
  });

  it("another tab that logged out silences this one, which does not sign on again", async () => {
    const app = await signedOn();
    const before = app.calls.requests.length;
    await app.otherTab(null);
    expect(app.App.push.active()).toBe(false);
    expect(app.calls.requests).toHaveLength(before);
  });
});

describe("what stands on the device", () => {
  it("has short titles, none of a temporary chat, and one begun a moment ago", async () => {
    const run = (id, more = {}) => ({ runId: id, status: "running", config: {}, bookmark: { id, title: `Run ${id}` }, ...more });
    const app = await signedOn({
      chats: [{ id: "c1", title: "", query: "Which  heat\npump?", timestamp: "2026-12-01" }, { id: "c2", title: "x".repeat(200), timestamp: "2026-12-02" }],
      runs: [run("new"), run("secret", { config: { temporary: true } })],
    });
    const titles = await vi.waitFor(() => {
      expect(app.kept.has("titles")).toBe(true);
      return app.kept.get("titles");
    });
    expect(titles).toMatchObject({ c1: "Which heat pump?", new: "Run new" });
    expect(titles.c2).toHaveLength(80);
    expect(Object.keys(titles).sort()).toEqual(["c1", "c2", "new"]);
  });

  it("keeps up with the list when the page goes to the background", async () => {
    const chats = [{ id: "c1", title: "Old", timestamp: "2026-12-01" }];
    const app = await signedOn({ chats });
    chats[0].title = "New";
    app.hide(true);
    await settle();
    expect(app.kept.get("titles")).toEqual({ c1: "New" });
  });
});

describe("with the open tab", () => {
  const running = () => ({ runId: "r1", startedAt: Date.now() - 60000, status: "running", config: { executionMode: "agent" }, metadata: {}, bookmark: { id: "c1", title: "Gold" } });

  it("hands the end to the worker instead of a second notification", async () => {
    const run = running();
    const app = await signedOn({ runs: [run] });
    app.emit();
    app.hide(true);
    run.status = "succeeded";
    app.emit();
    await settle();
    expect(app.calls.posted).toEqual([{ type: "tell", chat: "c1", kind: "done" }]);
    expect(app.calls.notes).toEqual([]);
  });

  it("keeps a temporary chat to itself", async () => {
    const run = { ...running(), config: { executionMode: "agent", temporary: true } };
    const app = await signedOn({ runs: [run] });
    app.emit();
    app.hide(true);
    run.status = "succeeded";
    app.emit();
    await settle();
    expect(app.calls.posted).toEqual([]);
    expect(app.calls.notes).toHaveLength(1);
  });

  it("opens the chat a notification was clicked for, and nothing odd", async () => {
    const app = await signedOn();
    app.said({ type: "consens-open-chat", chat: "c9" });
    app.said({ type: "consens-open-chat", chat: "a b" });
    app.said({ type: "else", chat: "c8" });
    expect(app.calls.opened).toEqual(["c9"]);
  });

  it("keeps the tap during browser startup until the account is known", async () => {
    const app = boot({ uid: "" });
    const kept = [];
    app.App.chatAddress = { afterSignIn: id => kept.push(id) };
    app.said({ type: "consens-open-chat", chat: "c9" });
    expect([kept, app.calls.opened]).toEqual([["c9"], []]);
  });

  it("passes the exact helper key even in the current chat, only for the signed-on account", async () => {
    const app = await signedOn();
    const openQuestion = vi.fn();
    app.App.connectPanel = { openQuestion };
    app.select("c9");
    const tap = { type: "consens-open-chat", chat: "c9", question: "b".repeat(32) };
    app.said(tap);
    app.App.authState = { known: true, uid: "other" };
    app.said(tap);
    expect(openQuestion.mock.calls).toEqual([["c9", tap.question]]);
  });

  it("keeps the chat of a notification for after the sign-in", async () => {
    const app = await signedOn();
    const kept = [];
    app.window.App.chatAddress = { afterSignIn: chat => kept.push(chat) };
    app.window.App.authState = { known: true, uid: "" };
    app.said({ type: "consens-open-chat", chat: "c9" });
    expect([kept, app.calls.opened]).toEqual([["c9"], []]);
  });

  it("hands a worker the same key for the question and its withdrawal", async () => {
    const app = await signedOn();
    const question = "c".repeat(32);
    app.App.push.tell("c1", "waiting", question);
    app.App.push.tell("c1", "over", question);
    await settle();
    expect(app.calls.posted).toEqual([{ type: "tell", chat: "c1", kind: "waiting", question }, { type: "over", chat: "c1", question }]);
  });

  it("hands on what was read on another device", async () => {
    const app = await signedOn();
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:news-over", { detail: { chat: "c1" } }));
    await settle();
    expect(app.calls.posted).toEqual([{ type: "over", chat: "c1" }]);
  });

  it("closes what was said of the chat that is now in front", async () => {
    const app = await signedOn();
    const note = { tag: "consens-chat-c1", close: vi.fn() };
    app.calls.notes.push(note);
    app.select("c1");
    app.emit();
    await settle();
    expect(note.close).toHaveBeenCalled();
  });
});

describe("questions only on the web", () => {
  filterRecovery(signedOn, true);

  it("uses the same subscription and updates the worker and server, even when the record is fresh", async () => {
    const run = { runId: "r1", status: "running", bookmark: { id: "c1" } };
    const app = await signedOn({ runs: [run] });
    const filter = app.document.getElementById("runNotifyQuestionsOnly");
    filter.click();
    await app.App.push.sync();
    expect(app.calls.subscribed).toHaveLength(1);
    expect(app.calls.requests.map(r => [r.body.endpoint, r.body.questions_only])).toEqual([
      [app.state.subscription.endpoint, undefined], [app.state.subscription.endpoint, true],
    ]);
    expect(app.kept.get("questionsOnly")).toBe(true);
    app.emit();
    app.hide(true);
    run.metadata = { hold: { id: "q", ask: true } };
    app.emit();
    app.emit();
    run.status = "succeeded";
    app.emit();
    await settle();
    expect(app.calls.posted).toEqual([{ type: "tell", chat: "c1", kind: "waiting" }]);
    expect(app.calls.notes).toEqual([]);
    app.hide(false);
    filter.click();
    await app.App.push.sync();
    expect(app.calls.requests.at(-1).body.questions_only).toBeUndefined();
    expect(app.kept.get("questionsOnly")).toBe(false);
  });
});
