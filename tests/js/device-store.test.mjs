/**
 * What an account keeps in this browser (static/js/device-store.js): its own
 * records only, with an end date and a limit per area, and one way for all of
 * them to go.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(app => app.dom.window.close()));

function boot(base, uid = "u1") {
  const state = { known: false, uid };
  const app = loadScripts(["static/js/device-store.js"], { before(window) {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
    window.App = { authState: { get known() { return state.known; }, get uid() { return state.uid; } },
      expectedSession: () => ({ verified: Boolean(uid), uid }) };
  } });
  contexts.push(app);
  return {
    store: app.window.App.deviceStore,
    auth(next) { Object.assign(state, { known: true, uid: next }); app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state")); },
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
    keys: () => [...base.records.keys()].map(key => JSON.parse(key).slice(0, 3).join("/")),
  };
}

describe("App.deviceStore", () => {
  it("gives a record back after a reload, by area and key, until it is removed", async () => {
    const base = database();
    const { store } = boot(base);
    const one = store.area("one", { most: 3, days: 1 }), two = store.area("two", { most: 3, days: 1 });
    expect(await one.put("a", { text: "first" })).toBe(true);
    await one.put("a", { text: "second" });
    await two.put("a", "other");
    const again = boot(base).store;
    expect(await again.area("one", { most: 3, days: 1 }).get("a")).toEqual({ text: "second" });
    expect(await again.area("one", { most: 3, days: 1 }).get("b")).toBeNull();
    await one.remove("a");
    expect(await one.get("a")).toBeNull();
    expect(await two.get("a")).toBe("other");
  });

  it("keeps the newest of an area and leaves the others alone", async () => {
    const base = database();
    const { store, keys, settle } = boot(base);
    await store.area("two", { most: 1, days: 1 }).put("x", 1);
    const one = store.area("one", { most: 2, days: 1 });
    for (const key of ["a", "b", "c"]) { await one.put(key, key); await settle(); }
    expect(keys()).toEqual(["u1/two/x", "u1/one/b", "u1/one/c"]);
  });

  it("ends a record on its day", async () => {
    const base = database();
    base.records.set(JSON.stringify(["u1", "one", "old", Date.now() - 1]), "old");
    const { store, auth, settle, keys } = boot(base);
    expect(await store.area("one", { most: 2, days: 1 }).get("old")).toBeNull();
    auth("u1");
    await settle();
    expect(keys()).toEqual([]);
  });

  it("forgets everything on sign-out, also what still waits to be written", async () => {
    const base = database();
    const { store, auth, settle } = boot(base);
    auth("u1");
    const area = store.area("one", { most: 9, days: 1 });
    await area.put("a", 1);
    const waiting = area.put("b", 2);
    auth(null);
    expect(await waiting).toBe(false);
    await settle();
    expect(base.records.size).toBe(0);
    expect(await area.put("c", 3)).toBe(false);
    expect(base.records.size).toBe(0);
  });

  it("shows nobody another account's records, and clears them when somebody signs in", async () => {
    const base = database();
    await boot(base).store.area("one", { most: 9, days: 1 }).put("a", 1);
    const other = boot(base, "u2");
    expect(await other.store.area("one", { most: 9, days: 1 }).get("a")).toBeNull();
    other.auth("u2");
    await other.settle();
    expect(base.records.size).toBe(0);
  });

  it("says so where the browser stores nothing", async () => {
    const { store } = boot({ open() { throw new Error("blocked"); } });
    const area = store.area("one", { most: 9, days: 1 });
    expect([await area.put("a", 1), await area.get("a"), await area.remove("a")]).toEqual([false, null, false]);
  });
});
