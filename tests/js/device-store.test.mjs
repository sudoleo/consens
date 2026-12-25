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

// `remembered`: whom the browser expects before Firebase has named anybody.
function boot(base, uid = "u1", { remembered = uid, named = null } = {}) {
  const state = { known: false, uid: named };
  const app = loadScripts(["static/js/device-store.js"], { before(window) {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
    window.App = { authState: { get known() { return state.known; }, get uid() { return state.uid; } },
      expectedSession: () => ({ verified: Boolean(remembered), uid: remembered }) };
  } });
  contexts.push(app);
  return {
    store: app.window.App.deviceStore,
    window: app.window,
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

  it("belongs to the account Firebase has named, also before the page announces it", async () => {
    const base = database();
    const rules = { most: 3, days: 1 };
    await boot(base).store.area("one", rules).put("a", "mine");
    expect(await boot(base, "", { named: "u1" }).store.area("one", rules).get("a")).toBe("mine");
    expect(await boot(base, "u1", { named: "u2" }).store.area("one", rules).get("a")).toBeNull();
    expect(await boot(base, "").store.area("one", rules).get("a")).toBeNull();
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

  it("keeps an area below its size, the oldest go first, and never one that is larger alone", async () => {
    const { store, keys, settle } = boot(database());
    const one = store.area("one", { most: 9, days: 1, chars: 10 });
    for (const key of ["a", "b", "c"]) { await one.put(key, "1234"); await settle(); }
    expect(keys()).toEqual(["u1/one/b", "u1/one/c"]);
    expect(await one.put("c", "12345678901")).toBe(false);
    expect(keys()).toEqual(["u1/one/b"]);
  });

  it("lets nothing go for something new in a strict area", async () => {
    const { store, keys } = boot(database());
    const one = store.area("one", { most: 2, days: 1, chars: 10, strict: true });
    expect([await one.put("a", "1234"), await one.put("b", "1234"), await one.put("c", "1")]).toEqual([true, true, false]);
    expect(await one.put("b", "1234567")).toBe(false);
    expect(await one.change("b", () => "1234567")).toBeNull();
    expect(await one.change("c", () => "1")).toBeNull();
    expect(await one.get("b")).toBe("1234");
    expect(keys()).toEqual(["u1/one/a", "u1/one/b"]);
  });

  it("lists an area, and removes what a rule names", async () => {
    const { store, settle } = boot(database());
    const one = store.area("one", { most: 9, days: 1 });
    for (const key of ["x1", "y1", "x2"]) { await one.put(key, key.toUpperCase()); await settle(); }
    await store.area("two", { most: 9, days: 1 }).put("x3", 1);
    expect(await one.all()).toEqual([["x1", "X1"], ["y1", "Y1"], ["x2", "X2"]]);
    await one.remove(key => key.startsWith("x"));
    expect(await one.all()).toEqual([["y1", "Y1"]]);
    expect(await store.area("two", { most: 9, days: 1 }).get("x3")).toBe(1);
  });

  it("changes a record in one step and keeps its end; only one of two takes it", async () => {
    const base = database();
    const one = boot(base).store.area("one", { most: 9, days: 1 }), other = boot(base).store.area("one", { most: 9, days: 1 });
    await one.put("a", { n: 1 });
    const end = JSON.parse([...base.records.keys()][0])[3];
    expect(await one.change("a", value => ({ n: value.n + 1 }))).toEqual({ before: { n: 1 }, after: { n: 2 } });
    expect(await one.change("a", () => undefined)).toBeNull();
    expect(await one.get("a")).toEqual({ n: 2 });
    expect(JSON.parse([...base.records.keys()][0])[3]).toBe(end);
    const taken = await Promise.all([one.change("a", () => null), other.change("a", () => null)]);
    expect(taken.filter(Boolean)).toEqual([{ before: { n: 2 }, after: null }]);
    expect(await one.change("a", () => null)).toBeNull();
    // Two tabs begin the same record: the second one sees the first one's.
    const add = value => old => [...(old || []), value];
    await Promise.all([one.change("b", add(1)), other.change("b", add(2))]);
    expect(await one.get("b")).toEqual([1, 2]);
  });

  it("says so where the browser stores nothing", async () => {
    const { store } = boot({ open() { throw new Error("blocked"); } });
    const area = store.area("one", { most: 9, days: 1 });
    expect([await area.put("a", 1), await area.get("a"), await area.remove("a"), await area.change("a", () => null), await area.all()]).toEqual([false, null, false, null, []]);
  });

  describe("a session that ended without a logout", () => {
    const rules = { most: 3, days: 2, aside: true };
    async function ended(page) {
      page.store.setAside("u1");
      page.auth("");
      await page.settle();
    }

    it("keeps nothing in the browser and has it again for the same account", async () => {
      const base = database(), page = boot(base);
      const waiting = page.store.area("waiting", rules), other = page.store.area("other", { most: 3, days: 2 });
      await waiting.put("a", "hello");
      await other.put("b", "not marked");
      await ended(page);
      expect(page.keys()).toEqual([]);
      expect([page.store.holding(), await waiting.all()]).toEqual([true, []]);
      page.auth("u1");
      expect(await waiting.all()).toEqual([["a", "hello"]]);
      expect([await other.get("b"), page.store.holding()]).toEqual([null, false]);
    });

    it("is over with another account and after a day", async () => {
      const base = database(), page = boot(base), waiting = page.store.area("waiting", rules);
      await waiting.put("a", "hello");
      await ended(page);
      page.auth("u2");
      page.auth("u1");
      expect(await waiting.all()).toEqual([]);
      await waiting.put("a", "hello");
      await ended(page);
      page.window.Date.now = () => Date.now() + 25 * 60 * 60 * 1000;
      page.auth("u1");
      expect(await waiting.all()).toEqual([]);
    });

    it("brings back once what two tabs held, and nothing over what is newer", async () => {
      const base = database(), one = boot(base), two = boot(base);
      const [mine, theirs] = [one, two].map(page => page.store.area("waiting", rules));
      await mine.put("a", "hello");
      await mine.put("b", "older");
      await Promise.all([one.store.setAside("u1"), two.store.setAside("u1")]);
      one.auth("");
      two.auth("");
      await one.settle();
      one.auth("u1");
      expect((await mine.all()).map(([key]) => key).sort()).toEqual(["a", "b"]);
      // Sent, and written anew, before the other tab woke.
      await mine.remove("a");
      await mine.put("b", "newer");
      two.auth("u1");
      expect(await theirs.all()).toEqual([["b", "newer"]]);
    });
  });
});
