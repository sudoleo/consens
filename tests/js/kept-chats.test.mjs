/**
 * The chat list and the consens chats opened last, kept in this browser
 * (static/js/kept-chats.js): there before the network has answered, never
 * older than what the list knows, and gone with the chat and the account.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(app => app.dom.window.close()); });
const settle = (ms = 260) => new Promise(resolve => setTimeout(resolve, ms));
const TIME = "2026-12-20T10:00:00Z", LATER = "2026-12-21T10:00:00Z";
const viewOf = (id, extra = {}) => ({ bookmark: { id, title: "Lisbon", timestamp: TIME }, running: null, conversationLoadFailed: false,
  turns: [{ id: "t1", question: "How warm is Lisbon in May?", consensus: "Around 22 degrees.", status: "completed" }], ...extra });

function boot(base, { uid = "u1", storage = {}, expected = "", hurry = 1 } = {}) {
  const state = { uid, runs: [], projects: [], open: new Set(), latest: vi.fn(async id => viewOf(id)), remember: vi.fn() };
  const app = loadScripts(["static/js/device-store.js", "static/js/kept-chats.js"], { before(window) {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
    Object.entries(storage).forEach(([key, value]) => window.localStorage.setItem(key, value));
    const wait = window.setTimeout.bind(window);
    window.setTimeout = (work, ms = 0, ...rest) => wait(work, ms / hurry, ...rest);
    window.bookmarksData = [];
    window.auth = { currentUser: { uid } };
    window.App = { authState: { known: true, get uid() { return state.uid; } }, runRegistry: { list: () => state.runs },
      chatAddress: { expected: () => expected }, bookmarkUi: { latest: state.latest, remember: state.remember },
      chatProjects: { ordered: () => state.projects, isOpen: id => state.open.has(id), usedAt: id => (id === "p1" ? 7 : 0), placed: () => state.placed } };
  } });
  contexts.push(app);
  const run = context => { state.runs = [context]; app.window.dispatchEvent(new app.window.CustomEvent("consensio:run-registry-change", { detail: { context } })); };
  return { state, window: app.window, kept: app.window.App.keptChats, run,
    saved: () => ({ "consensio.chatList.v1": app.window.localStorage.getItem("consensio.chatList.v1") }) };
}

describe("a kept chat", () => {
  it("stands there after a reload with the name the list has for it", async () => {
    const base = database(), page = boot(base);
    page.kept.keep("b1", viewOf("b1"));
    await settle();
    const later = boot(base, { expected: "b1" });
    later.window.bookmarksData = [{ id: "b1", title: "Lisbon in May", title_source: "user", timestamp: TIME }];
    const view = await later.kept.view("b1");
    expect(view).toEqual({ bookmark: { id: "b1", title: "Lisbon in May", title_source: "user", timestamp: TIME },
      turns: viewOf("b1").turns, conversationLoadFailed: false, running: null });
    expect(await later.kept.view("b2")).toBeNull();
  });

  it("drops the address prefetch when another account answers", async () => {
    const base = database();
    boot(base).kept.keep("b1", viewOf("b1"));
    await settle();
    const page = boot(base, { expected: "b1" });
    expect(await page.kept.view("b1")).toBeTruthy();
    page.state.uid = "u2";
    expect(await page.kept.view("b1")).toBeNull();
  });

  it("is not shown where the list knows of a newer message in it", async () => {
    const page = boot(database());
    page.kept.keep("b1", viewOf("b1"));
    await settle();
    page.window.bookmarksData = [{ id: "b1", timestamp: LATER }];
    expect(await page.kept.view("b1")).toBeNull();
  });

  it("is never one with Google data, on the user's computer, still running, temporary or incomplete", async () => {
    const base = database(), page = boot(base);
    page.kept.keep("b1", viewOf("b1"));
    await settle();
    // Google data came into it since.
    page.kept.keep("b1", viewOf("b1", { google: true }));
    page.kept.keep(`pc_mac_${"a".repeat(32)}`, viewOf("x"));
    page.kept.keep("b2", viewOf("b2", { running: { id: "t2" } }));
    page.kept.keep("b3", viewOf("b3", { conversationLoadFailed: true }));
    page.kept.keep("b4", viewOf("b4", { outdated: true }));
    page.kept.keep("b5", viewOf("b5", { turns: [{ id: "t1", status: "pending" }] }));
    page.state.runs = [{ bookmark: { id: "b6" }, config: { temporary: true } }];
    page.kept.keep("b6", viewOf("b6"));
    await settle();
    expect(base.records.size).toBe(0);
  });

  it("goes with a new message and comes back once its answer and check have ended", async () => {
    const base = database(), page = boot(base);
    page.kept.keep("b1", viewOf("b1"));
    await settle();
    const context = { bookmark: { id: "b1" }, status: "running", config: { executionMode: "agent" }, metadata: { requestSent: true } };
    page.run(context);
    await settle(40);
    expect(base.records.size).toBe(0);
    const later = boot(database(), { hurry: 40 });
    later.run(Object.assign(context, { status: "succeeded" }));
    later.run(Object.assign(context, { metadata: { requestSent: true, agentReview: { status: "completed" } } }));
    expect(later.state.latest).not.toHaveBeenCalled();
    await settle();
    // Asked for once, however many steps the end took.
    expect(later.state.latest.mock.calls).toEqual([["b1"]]);
    expect(later.state.remember.mock.calls.map(([id]) => id)).toEqual(["b1"]);
  });

  it("does not come back after it was deleted, or for another account", async () => {
    const base = database(), page = boot(base);
    page.kept.keep("b1", viewOf("b1"));
    page.kept.forget("b1");
    await settle();
    expect(await page.kept.view("b1")).toBeNull();
    page.kept.keep("b2", viewOf("b2"));
    page.state.uid = "u2";
    await settle();
    expect(base.records.size).toBe(0);
  });
});

describe("the kept list", () => {
  const chat = (n, extra = {}) => ({ id: `b${n}`, title: `Chat ${n}`, query: "Q", timestamp: new Date(Date.UTC(2026, 11, 20) - n * 36e5).toISOString(), pinned: false, project_id: null, ...extra });

  it("is the newest page, every pinned chat and the chats of the open projects", () => {
    const page = boot(database());
    page.state.projects = [{ id: "p2", name: "Closed" }, { id: "p1", name: "Trip", instructions: true }, { id: "d", draft: true, name: "" }];
    page.state.open.add("p1");
    const chats = Array.from({ length: 45 }, (_, n) => chat(n));
    chats[40].pinned = true;
    chats[41].project_id = "p1";
    chats[42].project_id = "p2";
    page.kept.saveList([...chats].reverse().concat({ id: `pc_mac_${"a".repeat(32)}`, timestamp: LATER }));
    const { projects, chats: kept } = boot(database(), { storage: page.saved() }).kept.list();
    expect(projects.map(project => [project.id, project.used])).toEqual([["p1", 7], ["p2", 0]]);
    expect(kept.map(item => item.id)).toEqual([...Array.from({ length: 35 }, (_, n) => `b${n}`), "b40", "b41"]);
  });

  it("removes the stored row immediately and accepts only deletions of its account", () => {
    const page = boot(database());
    page.kept.saveList([chat(1), chat(2)]);
    page.kept.deleted("b1", true);
    expect(page.kept.list().chats.map(row => row.id)).toEqual(["b2"]);
    const gone = page.window.App.bookmarkUi.goneElsewhere = vi.fn();
    for (const uid of ["u2", "u1"]) page.window.dispatchEvent(new page.window.StorageEvent("storage", {
      key: "consensio.chatDeleted", newValue: JSON.stringify({ uid, id: "b2" }),
    }));
    expect(gone.mock.calls).toEqual([["b2"]]);
  });

  it("ignores deletion for the previous account before the new login reaches the list", () => {
    const page = boot(database());
    const gone = page.window.App.bookmarkUi.goneElsewhere = vi.fn();
    page.window.auth.currentUser = { uid: "u2" };
    page.window.dispatchEvent(new page.window.StorageEvent("storage", {
      key: "consensio.chatDeleted", newValue: JSON.stringify({ uid: "u1", id: "same" }),
    }));
    expect(gone).not.toHaveBeenCalled();
  });

  it("does not return an address already prefetched for the previous account", async () => {
    const base = database();
    boot(base).kept.keep("b1", viewOf("b1"));
    await settle();
    const page = boot(base, { expected: "b1" });
    await settle(30);
    page.state.uid = "u2";
    expect(await page.kept.view("b1")).toBeNull();
  });

  it("has an end", () => {
    const page = boot(database());
    page.kept.saveList([chat(1)]);
    const saved = JSON.parse(page.saved()["consensio.chatList.v1"]);
    const old = { "consensio.chatList.v1": JSON.stringify({ ...saved, at: saved.at - 31 * 864e5 }) };
    expect(boot(database(), { storage: old }).kept.list()).toBeNull();
  });

  it("belongs to one account and goes when it is empty or forgotten", () => {
    const page = boot(database());
    page.kept.saveList([chat(1)]);
    expect(boot(database(), { uid: "u2", storage: page.saved() }).kept.list()).toBeNull();
    page.kept.saveList([]);
    expect(page.kept.list()).toBeNull();
    page.kept.saveList([chat(1)]);
    page.kept.forgetList();
    expect(page.kept.list()).toBeNull();
    expect(boot(database(), { storage: { "consensio.chatList.v1": "{broken" } }).kept.list()).toBeNull();
  });
});
