/**
 * The files of a draft across a reload (static/js/draft-files.js): kept in
 * App.deviceStore for the tab that attached them, gone once sent, removed or
 * signed out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

const STORE = "consensio.draftFiles.v1";
const FILE = { name: "plan.txt", mime: "text/plain", size: 4, data: "cGxhbg==" };
const contexts = [];
// One browser: its tabs share the locks, and a page that goes gives its own up.
let held = new Map();
afterEach(() => { held = new Map(); contexts.splice(0).forEach(app => app.dom.window.close()); });
function locksOf(page) {
  return {
    query: async () => ({ held: [...held].filter(([, owners]) => owners.size).map(([name]) => ({ name })) }),
    request: async (name, { ifAvailable, mode = "exclusive", signal }, work) => {
      const owners = held.get(name) || new Map();
      if (owners.size && (mode === "exclusive" || [...owners.values()].includes("exclusive"))) {
        if (ifAvailable) return work(null);
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("AbortError"))));
      }
      held.set(name, owners);
      owners.set(page, mode);
      try { return await work({ name }); }
      finally { owners.delete(page); }
    },
  };
}
// The page is gone, as for a reload; what it kept lies in `tab`.
function gone(page) { for (const owners of held.values()) owners.delete(page.page); }

function boot(base, { tab = null, uid = "u1", chat = "" } = {}) {
  const page = {};
  const state = { uid, chat, run: null, temporary: false };
  const app = loadScripts(["static/js/dictated-text.js", "static/js/composer-drafts.js", "static/js/device-store.js", "static/js/draft-files.js"], {
    body: '<div id="attachmentBar" hidden></div><textarea id="questionInput"></textarea>',
    before(window) {
      if (tab) window.sessionStorage.setItem(STORE, tab);
      Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
      window.crypto.randomUUID ||= () => "tab-" + Math.random();
      Object.defineProperty(window.navigator, "locks", { configurable: true, value: locksOf(page) });
      window.auth = { get currentUser() { return state.uid ? { uid: state.uid } : null; } };
      window.pendingAttachments = [];
      const bar = () => window.document.getElementById("attachmentBar");
      window.renderAttachmentChips = () => {
        bar().hidden = !window.pendingAttachments.length;
        window.dispatchEvent(new window.CustomEvent("consensio:attachments-change"));
      };
      window.App = {
        expectedSession: () => ({ verified: Boolean(state.uid), uid: state.uid }),
        attachments: { maxFiles: 2, exchange(next) {
          const left = { reads: 0, files: window.pendingAttachments };
          window.pendingAttachments = next?.files || [];
          window.renderAttachmentChips();
          return left.files.length ? left : null;
        } },
        temporaryChat: { armed: () => state.temporary },
        runRegistry: { opening: () => "", visible: () => state.run, list: () => (state.run ? [state.run] : []), isExecuting: () => true,
          getSelectedConversationIdentity: () => (state.chat ? { bookmarkId: state.chat } : null) },
      };
    },
  });
  contexts.push(app);
  const { window, document } = app;
  Object.defineProperty(document.getElementById("attachmentBar"), "offsetHeight", { configurable: true, get: () => 58 });
  return {
    ...app, state, page,
    attach(file = FILE) { window.pendingAttachments.push({ ...file }); window.renderAttachmentChips(); },
    show(chat, type = "saved-view", detail = {}) { state.chat = chat; window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type, ...detail } })); },
    signedIn: next => { state.uid = next; window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: next || null } })); },
    files: () => window.pendingAttachments.map(file => file.name),
    tab: () => window.sessionStorage.getItem(STORE),
    settle: (ms = 330) => new Promise(resolve => setTimeout(resolve, ms)),
  };
}

const names = base => [...base.records.values()].map(drafts => drafts.map(([key, files]) => `${key}: ${files.map(file => file.name)}`).join("; ")).sort();

describe("the files of a draft", () => {
  it("keeps the original and editable marks even for same-sized PNGs with identical endings", async () => {
    const base = database();
    const page = boot(base);
    const original = { name: "shot.png", mime: "image/png", size: 21, data: "AAAA" + "A".repeat(24) };
    const marked = text => ({ ...original, data: "BBBB" + "A".repeat(24),
      markup: { original, marks: [{ x: 10, y: 5, text }] } });
    page.attach(marked("A"));
    await page.settle();
    page.window.pendingAttachments[0] = marked("B");
    page.window.renderAttachmentChips();
    await page.settle();
    gone(page);
    const back = boot(base, { tab: page.tab() });
    await back.settle();
    expect(back.window.pendingAttachments).toEqual([marked("B")]);
  });

  it("are each tab's own once a tab was duplicated, and still come back to both", async () => {
    const base = database();
    const first = boot(base);
    first.attach();
    await first.settle();
    // Duplicating copies sessionStorage while the first tab stays open.
    const second = boot(base, { tab: first.tab() });
    await second.settle(700);
    expect(second.files()).toEqual(["plan.txt"]);

    second.window.pendingAttachments = [];
    second.window.renderAttachmentChips();
    await second.settle();
    expect(names(base)).toEqual(["new: plan.txt"]);
    second.attach({ ...FILE, name: "other.txt" });
    await second.settle();
    expect(names(base)).toEqual(["new: other.txt", "new: plan.txt"]);

    for (const [page, file] of [[first, "plan.txt"], [second, "other.txt"]]) {
      const tab = page.tab();
      gone(page);
      const again = boot(base, { tab });
      await again.settle();
      expect(again.files()).toEqual([file]);
    }
    expect(base.records.size).toBe(2);
  });

  for (const reset of ["sign-out", "cleared"]) {
    it(`separates tab records after ${reset} interrupts a duplicate reading its files`, async () => {
      const base = database();
      const source = boot(base);
      source.signedIn("u1");
      source.attach();
      expect(await source.window.App.draftFiles.flush()).toBe(true);
      const { base: slow, waiting, resume } = delayed({ open: base.open });
      const copy = boot(slow, { tab: source.tab() });
      await waiting;
      if (reset === "sign-out") {
        source.signedIn("");
        copy.signedIn("");
        source.signedIn("u1");
      } else copy.show("", "cleared");
      copy.signedIn("u1");
      resume();
      await copy.window.App.deviceStore.area("drafts", {}).all();
      if (reset === "sign-out") source.attach({ ...FILE, name: "original" });
      expect(await source.window.App.draftFiles.flush()).toBe(true);
      copy.attach({ ...FILE, name: "duplicate" });
      expect(await copy.window.App.draftFiles.flush()).toBe(true);
      expect(JSON.parse(copy.tab()).tab).not.toBe(JSON.parse(source.tab()).tab);
      for (const [page, file] of [[source, reset === "sign-out" ? "original" : FILE.name], [copy, "duplicate"]]) {
        gone(page);
        const again = boot(base, { tab: page.tab() });
        await again.window.App.draftFiles.restoring;
        expect(again.files()).toEqual([file]);
      }
    });
  }

  it("takes over the original record when the previous page releases it during reload", async () => {
    const base = database();
    const before = boot(base);
    before.attach();
    expect(await before.window.App.draftFiles.flush()).toBe(true);
    const page = boot(base, { tab: before.tab() });
    page.window.performance.getEntriesByType = () => [{ type: "reload" }];
    const locks = page.window.navigator.locks;
    const request = locks.request;
    let waited = false;
    locks.request = (name, options, work) => {
      if (options.signal) {
        waited = true;
        gone(before);
      }
      return request(name, options, work);
    };
    await page.window.App.draftFiles.restoring;
    expect(waited).toBe(true);
    expect(await page.window.App.draftFiles.flush()).toBe(true);
    expect(JSON.parse(page.tab()).tab).toBe(JSON.parse(before.tab()).tab);
    expect(names(base)).toEqual(["new: plan.txt"]);
  });

  it("evicts stale copies before an open tab when the old lock outlives each reload", async () => {
    const base = database();
    const other = boot(base);
    other.attach({ ...FILE, name: "other" });
    expect(await other.window.App.draftFiles.flush()).toBe(true);
    let page = boot(base);
    page.attach();
    expect(await page.window.App.draftFiles.flush()).toBe(true);
    for (let i = 0; i < 6; i++) {
      const before = page;
      page = boot(base, { tab: before.tab() });
      await page.window.App.draftFiles.restoring;
      expect(await page.window.App.draftFiles.flush()).toBe(true);
      gone(before);
    }
    expect(names(base)).toContain("new: other");
    const fresh = boot(base);
    fresh.attach({ ...FILE, name: "fresh" });
    expect(await fresh.window.App.draftFiles.flush()).toBe(true);
    expect(names(base)).toContain("new: fresh");
    expect(base.records.size).toBeLessThanOrEqual(5);
    gone(other);
    const back = boot(base, { tab: other.tab() });
    await back.window.App.draftFiles.restoring;
    expect(back.files()).toEqual(["other"]);
  });

  it("preserves the shared snapshot for the slower copy when the first tab sends during restore", async () => {
    const base = database();
    const source = boot(base);
    source.show("a");
    source.attach({ ...FILE, name: "A1" });
    source.attach({ ...FILE, name: "A2" });
    source.show("c");
    source.attach({ ...FILE, name: "C" });
    expect(await source.window.App.draftFiles.flush()).toBe(true);
    gone(source);

    const { base: slow, waiting, resume } = delayed({ open: base.open });
    const sent = boot(base, { tab: source.tab() });
    const copy = boot(slow, { tab: source.tab() });
    sent.show("a", "created", { context: { basis: { bookmarkId: "a" }, metadata: { unsent: true } } });
    copy.show("a");
    await waiting;
    await sent.window.App.draftFiles.restoring;
    await vi.waitFor(() => expect(names(base)).toContain("c: C"));
    resume();
    await copy.window.App.draftFiles.restoring;
    expect(copy.files()).toEqual(["A1", "A2"]);
    copy.window.pendingAttachments.shift();
    copy.window.renderAttachmentChips();
    expect(await copy.window.App.draftFiles.flush()).toBe(true);
    expect(base.records.size).toBe(2);

    for (const [page, expected] of [[sent, []], [copy, ["A2"]]]) {
      gone(page);
      const again = boot(base, { tab: page.tab() });
      await again.window.App.draftFiles.restoring;
      again.show("a");
      expect(again.files()).toEqual(expected);
      again.show("c");
      expect(again.files()).toEqual(["C"]);
    }
  });

  it("saves a removal in the duplicate before a quick reload without changing the original", async () => {
    const base = database();
    const source = boot(base);
    source.attach({ ...FILE, name: "A1" });
    source.attach({ ...FILE, name: "A2" });
    expect(await source.window.App.draftFiles.flush()).toBe(true);
    const copy = boot(base, { tab: source.tab() });
    await copy.window.App.draftFiles.restoring;
    copy.window.pendingAttachments.shift();
    copy.window.renderAttachmentChips();
    // Drain queued writes without waiting for a lock timeout.
    await Promise.resolve();
    await copy.window.App.deviceStore.area("drafts", {}).all();
    gone(copy);
    const again = boot(base, { tab: copy.tab() });
    await again.window.App.draftFiles.restoring;
    expect(again.files()).toEqual(["A2"]);
    expect(source.files()).toEqual(["A1", "A2"]);
  });

  it("stay stored through every moment of a change of chat", async () => {
    const base = database();
    const page = boot(base);
    page.show("alpha");
    page.attach();
    await page.settle();
    const tab = page.tab();
    const seen = [];
    const look = () => seen.push(`${names(base)} ${page.tab() === null ? "lost" : "marked"}`);
    page.show("beta");
    look();
    for (let step = 0; step < 40; step += 1) { await new Promise(resolve => setTimeout(resolve, 10)); look(); }
    expect(new Set(seen)).toEqual(new Set(["alpha: plan.txt marked"]));
    expect(JSON.parse(page.tab()).tab).toBe(JSON.parse(tab).tab);
  });

  it("are there again after a reload, each with its chat, and their room from the first frame", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    page.show("alpha");
    page.attach({ ...FILE, name: "photo.png", passage: "linked" });
    page.show("beta");
    page.show("");
    await page.settle();

    gone(page);

    const again = boot(base, { tab: page.tab() });
    again.window.App.draftFiles.seed();
    const bar = again.document.getElementById("attachmentBar");
    expect([bar.hidden, bar.style.minHeight]).toEqual([false, "58px"]);
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
    expect(bar.style.minHeight).toBe("");
    expect(again.window.pendingAttachments[0].data).toBe(FILE.data);
    again.show("alpha");
    expect(again.files()).toEqual(["photo.png"]);
    expect(again.window.pendingAttachments[0].passage).toBe("linked");
  });

  it("go when they are removed, sent, or their chat is deleted", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    expect([...base.records.values()].map(drafts => drafts.map(([key, files]) => [key, files.map(file => file.name)]))).toEqual([[["new", ["plan.txt"]]]]);
    page.window.pendingAttachments = [];
    page.window.renderAttachmentChips();
    await page.settle();
    expect(base.records.size).toBe(0);
    expect(page.tab()).toBeNull();

    page.show("alpha"); page.attach(); page.show("");
    await page.settle();
    expect(base.records.size).toBe(1);
    page.window.App.composerDrafts.drop("alpha");
    await page.settle();
    expect(base.records.size).toBe(0);
  });

  it("does not restore a chat deleted while the database was being read", async () => {
    const base = database();
    const page = boot(base);
    page.show("alpha");
    page.attach();
    await vi.waitFor(() => expect(base.records.size).toBe(1));
    gone(page);
    const again = boot(base, { tab: page.tab() });
    again.window.App.composerDrafts.drop("alpha");
    await again.window.App.draftFiles.restoring;
    again.show("alpha");
    expect(again.files()).toEqual([]);
    await vi.waitFor(() => expect(base.records.size).toBe(0));
  });

  it("never renews a file's expiry with the tab, even through a reload", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await vi.waitFor(() => expect(base.records.size).toBe(1));
    const stored = () => [...base.records.values()][0][0][1];
    const expires = stored()[0].expires;
    gone(page);
    const again = boot(base, { tab: page.tab() });
    await again.window.App.draftFiles.restoring;
    again.attach({ ...FILE, name: "other.pdf" });
    await vi.waitFor(() => expect(stored()).toHaveLength(2));
    expect(stored()[0].expires).toBe(expires);
    stored()[0].expires = Date.now() - 1;
    gone(again);
    const last = boot(base, { tab: again.tab() });
    await last.window.App.draftFiles.restoring;
    expect(last.files()).toEqual(["other.pdf"]);
  });

  it("are nobody else's: signing out and another account clear them away", async () => {
    const base = database();
    const page = boot(base);
    page.signedIn("u1");
    page.attach();
    await page.settle();
    const tab = page.tab();
    page.signedIn("");
    await page.settle();
    expect(base.records.size).toBe(0);

    page.signedIn("u1"); page.attach(); await page.settle();
    expect(base.records.size).toBe(1);
    const other = boot(base, { tab, uid: "u2" });
    other.signedIn("u2");
    await other.settle();
    expect(other.files()).toEqual([]);
    expect(base.records.size).toBe(0);
  });

  it("of a temporary chat or from Google Drive are never stored", async () => {
    const base = database();
    const page = boot(base);
    page.attach({ ...FILE, origin: { source: "google_drive", id: "x" } });
    await page.settle();
    expect(base.records.size).toBe(0);
    page.window.pendingAttachments = [];
    page.state.temporary = true;
    page.window.dispatchEvent(new page.window.CustomEvent("consensio:temporary-chat"));
    page.attach();
    await page.settle();
    expect(base.records.size).toBe(0);
    expect(page.tab()).toBeNull();
  });

  it("do not come into the next message when this one was sent before they were back", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    gone(page);
    const again = boot(base, { tab: page.tab() });
    again.show("", "created", { context: { metadata: { unsent: true } } });
    await again.settle();
    expect(again.files()).toEqual([]);
    expect(base.records.size).toBe(0);
  });

  it("stay with their chat when a message goes out in another one before they were back", async () => {
    const base = database();
    const page = boot(base);
    page.show("alpha");
    page.attach();
    page.show("beta");
    page.show("alpha");
    await page.settle();
    gone(page);
    const again = boot(base, { tab: page.tab(), chat: "alpha" });
    again.show("beta");
    again.show("beta", "created", { context: { basis: { bookmarkId: "beta" }, metadata: { unsent: true } } });
    await again.settle();
    expect(again.files()).toEqual([]);
    again.show("alpha");
    expect(again.files()).toEqual(["plan.txt"]);
    expect(names(base)).toEqual(["alpha: plan.txt"]);
  });

  it("does not save new text or files for the previous expected account while identity is pending", async () => {
    const base = database();
    const page = boot(base);
    const { window } = page;
    window.auth = { currentUser: { uid: "u2" } };
    page.show("", "cleared");
    window.document.getElementById("questionInput").value = "new words";
    page.attach();
    window.dispatchEvent(new window.Event("pagehide"));
    await page.settle(60);
    expect(page.tab()).toBeNull();
    expect(names(base)).toEqual([]);
    expect(window.sessionStorage.getItem("consensio.composerDrafts.v1")).toBeNull();
    page.signedIn("u2");
    await page.settle(60);
    expect(JSON.parse(page.tab()).uid).toBe("u2");
    expect(names(base)).toEqual(["new: plan.txt"]);
    expect(JSON.parse(window.sessionStorage.getItem("consensio.composerDrafts.v1")).uid).toBe("u2");
  });

  it("are stored and named at once, for a reload right after", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle(0);
    // The page goes on the next moment, before anything answered.
    expect(JSON.parse(page.tab())).toMatchObject({ uid: "u1" });
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await page.settle(60);
    expect(names(base)).toEqual(["new: plan.txt"]);
    gone(page);
    const again = boot(base, { tab: page.tab() });
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
  });

  it("come back without an error whatever the page reports meanwhile, and nobody listens afterwards", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    gone(page);
    const again = boot(base, { tab: page.tab() });
    const errors = [];
    again.window.addEventListener("error", event => { errors.push(event.message); event.preventDefault(); });
    const removed = vi.spyOn(again.window, "removeEventListener");
    for (const type of ["opening", "opening-failed", "saved-view", "visible-cleared"]) again.show("", type);
    again.show("", "created", { context: { metadata: {} } });
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
    expect(errors).toEqual([]);
    expect(removed.mock.calls.map(([type]) => type)).toContain("consensio:run-registry-change");
  });

  it("are back beside an answer that is picked up again after the reload", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    gone(page);
    const again = boot(base, { tab: page.tab() });
    again.show("", "created", { context: { metadata: { resumed: true } } });
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
  });

  it("stay with the page where the browser stores nothing", async () => {
    const page = boot({ open() { throw new Error("blocked"); } });
    const warn = page.window.App.showPopup = vi.fn();
    page.attach();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/before you close/)));
    expect(page.files()).toEqual(["plan.txt"]);
  });
});

// Hold the first real transaction at open, leaving later operations in the
// device store's queue until the test releases it.
function delayed(base = database()) {
  const open = base.open;
  const opened = Promise.withResolvers(), release = Promise.withResolvers();
  base.open = () => {
    base.open = open;
    const request = {}, real = open();
    real.onsuccess = () => {
      request.result = real.result;
      opened.resolve();
      release.promise.then(() => request.onsuccess());
    };
    return request;
  };
  return { base, waiting: opened.promise, resume: release.resolve };
}

describe("a requested reload after a deploy", () => {
  const words = page => JSON.parse(page.window.sessionStorage.getItem("consensio.composerDrafts.v1"));
  const type = (page, text) => {
    const field = page.document.getElementById("questionInput");
    field.value = text;
    field.dispatchEvent(new page.window.InputEvent("input", { bubbles: true }));
  };

  it("waits for the write and saves even words typed while it was waiting", async () => {
    const { base, waiting, resume } = delayed();
    const page = boot(base);
    type(page, "before");
    page.attach();
    const done = vi.fn();
    const saving = page.window.App.composerDrafts.saveForReload().then(done);
    await waiting;
    expect(done).not.toHaveBeenCalled();
    type(page, "during");
    resume();
    await saving;
    expect(done).toHaveBeenCalledWith(true);
    expect(names(base)).toEqual(["new: plan.txt"]);
    expect(words(page)).toEqual({ uid: "u1", drafts: [["new", "during"]] });
  });

  it("keeps a second file added while the first is being saved", async () => {
    const { base, waiting, resume } = delayed();
    const page = boot(base);
    page.attach();
    const saving = page.window.App.composerDrafts.saveForReload();
    await waiting;
    page.attach({ ...FILE, name: "second.txt" });
    resume();
    expect(await saving).toBe(false);
    expect(page.files()).toEqual(["plan.txt", "second.txt"]);
    expect(await page.window.App.composerDrafts.saveForReload()).toBe(true);
    expect(names(base)).toEqual(["new: plan.txt,second.txt"]);
  });

  it("never approves a late write after a change of account", async () => {
    const { base, waiting, resume } = delayed();
    const page = boot(base);
    type(page, "private");
    page.attach();
    const saving = page.window.App.composerDrafts.saveForReload();
    await waiting;
    page.signedIn("u2");
    type(page, "other");
    resume();
    expect(await saving).toBe(false);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    expect(words(page)).toEqual({ uid: "u2", drafts: [["new", "other"]] });
    expect(page.tab()).toBeNull();
    expect(page.files()).toEqual([]);
    expect(await page.window.App.deviceStore.area("drafts", {}).all()).toEqual([]);
  });

  it("keeps a temporary chat and its file in memory only", async () => {
    const base = database();
    const page = boot(base);
    page.state.temporary = true;
    page.window.dispatchEvent(new page.window.CustomEvent("consensio:temporary-chat"));
    type(page, "private");
    page.attach();
    expect(await page.window.App.composerDrafts.saveForReload()).toBe(false);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    expect(words(page)).toBeNull();
    expect(page.tab()).toBeNull();
    expect(names(base)).toEqual([]);
    expect(page.files()).toEqual(["plan.txt"]);
  });

  it("keeps the page when the file cannot be stored or has been evicted", async () => {
    for (const base of [database(), { open() { throw new Error("blocked"); } }]) {
      const page = boot(base);
      page.attach();
      if (base.records) {
        expect(await page.window.App.composerDrafts.saveForReload()).toBe(true);
        base.records.clear();
      }
      expect(await page.window.App.composerDrafts.saveForReload()).toBe(false);
      expect(page.files()).toEqual(["plan.txt"]);
    }
  });

  it("also requires the tab marker and the entire text to fit", async () => {
    const page = boot(database());
    type(page, "x".repeat(200001));
    expect(await page.window.App.composerDrafts.saveForReload()).toBe(false);
    type(page, "fits");
    vi.spyOn(page.window.Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(await page.window.App.composerDrafts.saveForReload()).toBe(false);
    page.attach();
    expect(await page.window.App.draftFiles.flush()).toBe(false);
    expect(page.files()).toEqual(["plan.txt"]);
  });
});
