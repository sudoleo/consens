/**
 * The chats of the user's own plans opened last, kept in this browser
 * (static/js/connect-kept.js): read while their computer is away, and gone
 * with the chat, the computer and the account.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

const chatOf = (letter, device = "mac") => `pc_${device}_${letter.repeat(32)}`;
const CHAT = chatOf("a");
const turns = [{ id: "t1", question: "How warm is Lisbon in May?", consensus: "Around 22 degrees.", status: "completed" }];
const contexts = [];
afterEach(() => contexts.splice(0).forEach(app => app.dom.window.close()));
const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));

function boot(base, { uid = "u1" } = {}) {
  const listeners = [];
  const state = { uid, devices: ["mac"], allowed: ["claude"], temporary: false, projects: {}, away: false, runs: [], open: "", refreshed: [], remembered: [] };
  const app = loadScripts(["static/js/device-store.js", "static/js/connect-kept.js"], { before(window) {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
    window.bookmarksData = [{ id: CHAT, title: "Lisbon", timestamp: "2026-12-20T10:00:00Z" }];
    const chat = id => { const match = /^pc_(.+)_[0-9a-f]{32}$/.exec(id || ""); return match ? { device: match[1] } : null; };
    window.App = {
      authState: { known: true, get uid() { return state.uid; } }, runRegistry: { list: () => state.runs },
      agentChat: { openChat: () => state.open }, connectChats: { isAway: id => Boolean(id) && state.away },
      bookmarkUi: { latest: async () => ({ turns: [...turns, { id: "t2", consensus: "Fewer in winter." }] }),
        // As firebase.js: what the page remembers is kept too.
        remember: (id, view) => { state.remembered.push(id); window.App.connectKept.keep(id, view.turns); }, refresh: id => state.refreshed.push(id) },
      connect: { chat, user: () => state.uid, allowed: () => state.allowed, status: () => "ready", devices: () => state.devices.map(id => ({ id })),
        isTemporary: () => state.temporary, project: id => state.projects[id] || null, learn: (id, project) => { state.projects[id] = project; },
        fetch: async url => ({ json: async () => ({ bookmark: { id: decodeURIComponent(url.split("/").pop()), title: "", query: "", timestamp: null } }) }),
        subscribe: listener => listeners.push(listener) },
    };
  } });
  contexts.push(app);
  return { state, window: app.window, kept: app.window.App.connectKept, tell: change => listeners.forEach(listener => listener(change)),
    ended(run) { app.window.dispatchEvent(new app.window.CustomEvent("consensio:run-registry-change", { detail: { context: run } })); } };
}

describe("App.connectKept", () => {
  it("shows a dated copy without a list entry and never restores access from it", async () => {
    const base = database(), page = boot(base);
    page.state.projects[CHAT] = { id: "0123456789ab", access: "folder" };
    page.kept.keep(CHAT, turns);
    await settle();
    const later = boot(base);
    later.window.bookmarksData = [];
    expect(await later.kept.view(CHAT)).toEqual({ turns, savedAt: expect.any(Number), running: null, conversationLoadFailed: false,
      bookmark: { id: CHAT, title: "Lisbon", query: "Lisbon", timestamp: "2026-12-20T10:00:00Z" } });
    expect(later.state.projects[CHAT]).toBeUndefined();
    expect(await later.kept.view(chatOf("b"))).toBeNull();
  });

  it("never keeps a temporary chat, an empty one, or one of consens", async () => {
    const base = database(), page = boot(base);
    page.kept.keep(CHAT, []);
    page.kept.keep(CHAT, [{ ...turns[0], status: "running" }]);
    page.kept.keep("a".repeat(32), turns);
    page.state.temporary = true;
    page.kept.keep(CHAT, turns);
    page.state.temporary = false;
    page.state.runs = [{ bookmark: { id: CHAT }, config: { temporary: true } }];
    page.kept.keep(CHAT, turns);
    await settle();
    expect(base.records.size).toBe(0);
  });

  it("keeps only the last twenty regular chats, for thirty days and for their owner", async () => {
    const base = database(), page = boot(base);
    const ids = Array.from({ length: 21 }, (_, n) => `pc_mac_${String(n).padStart(32, "0")}`);
    for (const id of ids) { page.kept.keep(id, turns); await settle(8); }
    await settle();
    page.state.temporary = true;
    page.kept.keep(CHAT, turns);
    await settle();
    const offline = boot(base);
    offline.state.away = true;
    expect(base.records.size).toBe(20);
    expect(await offline.kept.view(CHAT)).toBeNull();
    expect(await offline.kept.view(ids[0])).toBeNull();
    expect((await offline.kept.view(ids[1])).turns).toEqual(turns);
    expect((await offline.kept.view(ids[20])).turns).toEqual(turns);
    expect(await boot(base, { uid: "u2" }).kept.view(ids[20])).toBeNull();
    const later = boot(base);
    const now = Date.now();
    later.window.Date.now = () => now + 31 * 864e5;
    expect(await later.kept.view(ids[20])).toBeNull();
  });

  it.each(["forget", "switch"])("rejects a late read after %s", async change => {
    const page = boot(database());
    page.kept.keep(CHAT, turns);
    await settle();
    const fetch = page.window.App.connect.fetch;
    page.window.App.connect.fetch = url => {
      if (change === "forget") page.kept.forget(CHAT);
      else page.state.uid = "u2";
      return fetch(url);
    };
    expect(await page.kept.view(CHAT)).toBeNull();
  });

  it("forgets a deleted chat, also one whose last words were still coming", async () => {
    const base = database(), page = boot(base);
    page.kept.keep(CHAT, turns);
    await settle();
    page.kept.keep(CHAT, turns);
    page.kept.forget(CHAT);
    await settle();
    expect(base.records.size).toBe(0);
  });

  it("forgets a computer's chats once it is disconnected, and all without the plans", async () => {
    const base = database(), page = boot(base);
    page.kept.keep(CHAT, turns);
    page.kept.keep(chatOf("b", "tower"), turns);
    await settle();
    page.tell();
    await settle();
    expect([...base.records.keys()].map(key => JSON.parse(key)[2])).toEqual([CHAT]);
    page.state.allowed = [];
    page.tell({ account: true });
    await settle();
    expect(base.records.size).toBe(0);
  });

  it("is empty after signing out and for another account", async () => {
    const base = database(), page = boot(base);
    page.kept.keep(CHAT, turns);
    await settle();
    expect(await boot(base, { uid: "u2" }).kept.view(CHAT)).toBeNull();
    page.state.uid = "";
    page.window.dispatchEvent(new page.window.CustomEvent("consensio:auth-state"));
    await settle();
    expect(base.records.size).toBe(0);
    expect(await page.kept.view(CHAT)).toBeNull();
  });

  it("keeps the answer that has just ended here", async () => {
    const base = database(), page = boot(base);
    const run = { status: "running", bookmark: { id: CHAT }, config: { planDevice: "mac" }, metadata: { requestSent: true } };
    page.ended(run);
    run.status = "succeeded";
    page.ended(run); page.ended(run);
    await settle(1650);
    expect((await page.kept.view(CHAT)).turns.map(turn => turn.id)).toEqual(["t1", "t2"]);
  });

  it("never keeps an account's chat under the next one", async () => {
    const base = database(), page = boot(base);
    page.kept.keep(CHAT, turns);
    page.state.uid = "u2";
    await settle();
    expect(base.records.size).toBe(0);
    // Between two accounts the page's parts learn of it one after the other.
    page.window.App.connect.user = () => "u1";
    page.kept.keep(CHAT, turns);
    await settle();
    expect(base.records.size).toBe(0);
  });

  it("does not bring back a chat that is deleted while its last words are asked for", async () => {
    const base = database(), page = boot(base);
    let said;
    page.window.App.bookmarkUi.latest = () => new Promise(resolve => { said = resolve; });
    page.kept.renew(CHAT);
    await settle(1550);
    page.kept.forget(CHAT);
    said({ turns });
    await settle();
    expect(page.state.remembered).toEqual([]);
    page.kept.renew(CHAT);
    page.kept.forget(CHAT);
    said = null;
    await settle(1550);
    expect([base.records.size, said]).toEqual([0, null]);
  });

  it("takes in a chat only once it was opened here", async () => {
    const base = database(), page = boot(base);
    page.kept.update(CHAT, turns);
    await settle();
    expect(base.records.size).toBe(0);
    page.kept.keep(CHAT, turns);
    page.kept.update(CHAT, [...turns, { id: "t2", consensus: "x" }]);
    await settle();
    expect((await page.kept.view(CHAT)).turns.map(turn => turn.id)).toEqual(["t1", "t2"]);
  });

  it("keeps the refined answer once its check has ended", async () => {
    const page = boot(database());
    page.kept.keep(CHAT, turns);
    page.kept.renew(CHAT);
    page.kept.renew("a".repeat(32));
    await settle(1650);
    expect((await page.kept.view(CHAT)).turns.map(turn => turn.id)).toEqual(["t1", "t2"]);
    expect(page.state.remembered).toEqual([CHAT]);
  });

  it("asks for the open chat again once its computer is back", () => {
    const page = boot(database());
    page.state.open = CHAT;
    page.tell();
    page.state.away = true;
    page.tell(); page.tell();
    expect(page.state.refreshed).toEqual([]);
    page.state.away = false;
    page.tell(); page.tell();
    expect(page.state.refreshed).toEqual([CHAT]);
  });

  it("asks again too when the page only learned after the opening that the computer could not answer", () => {
    const page = boot(database());
    page.state.open = CHAT;
    page.tell();
    page.kept.unchecked(CHAT);
    page.tell(); page.tell();
    expect(page.state.refreshed).toEqual([CHAT]);
  });

  it("says nothing of a saved copy while the chat's answer runs, and takes the notice away once its computer is back", () => {
    const page = boot(database()), notice = () => page.window.document.getElementById("planChatSaved");
    page.window.App.format = { dateTime: () => "28 Dec, 10:45" };
    page.window.App.t = (text, values) => text.replace("{when}", values.when);
    page.window.document.body.innerHTML = '<div id="agentAnswer"></div>';
    const run = { status: "running", bookmark: { id: CHAT } };
    page.state.runs = [run];
    page.state.open = CHAT;
    page.tell();
    page.state.away = true;
    page.tell();
    expect(notice()).toBeNull();
    page.state.away = false;
    page.tell();
    // A copy is on the page, and a run takes over before the computer is back.
    page.state.runs = [];
    page.state.away = true;
    page.tell();
    expect(notice().textContent).toContain("28 Dec, 10:45");
    page.state.runs = [run];
    page.state.away = false;
    page.tell();
    expect(notice()).toBeNull();
  });

  it("breaks nothing where the browser stores nothing", async () => {
    const page = boot({ open() { throw new Error("blocked"); } });
    page.kept.keep(CHAT, turns);
    page.kept.forget(chatOf("b"));
    expect(await page.kept.view(CHAT)).toBeNull();
  });
});
