/**
 * The files of a draft across a reload (static/js/draft-files.js): kept in
 * this browser's IndexedDB for the tab and account that attached them, gone
 * once sent, removed, signed out or a week old.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const STORE = "consensio.draftFiles.v1";
const FILE = { name: "plan.txt", mime: "text/plain", size: 4, data: "cGxhbg==" };
const DAY = 864e5;
const contexts = [];
afterEach(() => contexts.splice(0).forEach(app => app.dom.window.close()));

// The few calls the module makes, over a Map that outlives the page.
function database() {
  const records = new Map();
  const later = value => { const asked = { result: value }; queueMicrotask(() => asked.onsuccess?.()); return asked; };
  const all = {
    getAllKeys: () => later([...records.keys()].map(key => JSON.parse(key))),
    get: key => later(structuredClone(records.get(JSON.stringify(key)))),
    put: (value, key) => { records.set(JSON.stringify(key), structuredClone(value)); },
    delete: key => { records.delete(JSON.stringify(key)); },
    clear: () => records.clear(),
  };
  const open = () => {
    const opening = { result: { createObjectStore() {}, close() {}, transaction() {
      const deal = { objectStore: () => all };
      setTimeout(() => deal.oncomplete?.(), 1);
      return deal;
    } } };
    queueMicrotask(() => opening.onsuccess());
    return opening;
  };
  return { records, open, names: () => [...records.values()].map(drafts => drafts.map(([key, files]) => [key, files.map(file => file.name)])) };
}

function boot(base, { tab = null, uid = "u1", chat = "" } = {}) {
  const state = { uid, chat, run: null, temporary: false };
  const app = loadScripts(["static/js/composer-drafts.js", "static/js/draft-files.js"], {
    body: '<div id="attachmentBar" hidden></div><textarea id="questionInput"></textarea>',
    before(window) {
      if (tab) window.sessionStorage.setItem(STORE, tab);
      Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
      window.crypto.randomUUID ||= () => "tab-" + Math.random();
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
    ...app, state,
    attach(file = FILE) { window.pendingAttachments.push({ ...file }); window.renderAttachmentChips(); },
    show(chat, type = "saved-view", detail = {}) { state.chat = chat; window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type, ...detail } })); },
    signedIn: next => { state.uid = next; window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: next || null } })); },
    files: () => window.pendingAttachments.map(file => file.name),
    tab: () => window.sessionStorage.getItem(STORE),
    settle: () => new Promise(resolve => setTimeout(resolve, 330)),
  };
}

describe("the files of a draft", () => {
  it("are there again after a reload, each with its chat, and their room from the first frame", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    page.show("alpha");
    page.attach({ ...FILE, name: "photo.png" });
    page.show("beta");
    page.show("");
    await page.settle();

    const again = boot(base, { tab: page.tab() });
    again.window.App.draftFiles.seed();
    const bar = again.document.getElementById("attachmentBar");
    expect([bar.hidden, bar.style.minHeight]).toEqual([false, "58px"]);
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
    expect(bar.style.minHeight).toBe("");
    expect(again.window.pendingAttachments[0].data).toBe(FILE.data);
    again.show("alpha");
    expect(again.files()).toEqual(["photo.png"]);
  });

  it("go when they are removed, sent, or their chat is deleted", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    expect(base.names()).toEqual([[["new", ["plan.txt"]]]]);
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

  it("last a week, and tabs that are gone do not pile up", async () => {
    const base = database();
    const put = (tab, days) => base.records.set(JSON.stringify(["u1", tab, Date.now() - days * DAY]), [["new", [FILE]]]);
    put("old", 8);
    for (let n = 1; n <= 6; n++) put(`tab-${n}`, n / 2);
    const page = boot(base, { tab: JSON.stringify({ uid: "u1", tab: "old", height: 58, chat: "new" }) });
    await page.settle();
    expect(page.files()).toEqual([]);
    page.signedIn("u1");
    await page.settle();
    expect([...base.records.keys()].map(key => JSON.parse(key)[1])).toEqual(["tab-1", "tab-2", "tab-3", "tab-4"]);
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
    const again = boot(base, { tab: page.tab() });
    again.show("", "created", { context: { metadata: { unsent: true } } });
    await again.settle();
    expect(again.files()).toEqual([]);
    expect(base.records.size).toBe(0);
  });

  it("are back beside an answer that is picked up again after the reload", async () => {
    const base = database();
    const page = boot(base);
    page.attach();
    await page.settle();
    const again = boot(base, { tab: page.tab() });
    again.show("", "created", { context: { metadata: { resumed: true } } });
    await vi.waitFor(() => expect(again.files()).toEqual(["plan.txt"]));
  });

  it("stay with the page where the browser stores nothing", async () => {
    const page = boot({ open() { throw new Error("blocked"); } });
    page.attach();
    await page.settle();
    expect(page.files()).toEqual(["plan.txt"]);
  });
});
