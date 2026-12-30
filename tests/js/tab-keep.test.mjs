/**
 * What a tab holds of its writer outlives it (static/js/tab-keep.js): the next
 * new page takes over what closed tabs left, for the same account alone.
 */
import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const KEY = "consensio.composerDrafts.v1";
const DAY = 24 * 60 * 60 * 1000;

// One browser: `local` is shared by its tabs, `session` belongs to one.
function boot(local, { session = {}, uid = "u1", native = false, scripts = [], ahead = 0 } = {}) {
  const state = { uid };
  const { window } = loadScripts(["static/js/tab-keep.js", ...scripts], {
    body: '<textarea id="questionInput"></textarea>',
    before(page) {
      for (const [key, value] of Object.entries(local)) page.localStorage.setItem(key, value);
      for (const [key, value] of Object.entries(session)) page.sessionStorage.setItem(key, value);
      if (ahead) { const now = page.Date.now; page.Date.now = () => now() + ahead; }
      page.App = { ...page.App, native: native ? {} : null, expectedSession: () => ({ verified: Boolean(state.uid), uid: state.uid }),
        dictated: { pieces: () => [], set() {} },
        runRegistry: { opening: () => "", visible: () => null, list: () => [], getSelectedConversationIdentity: () => null } };
    },
  });
  const all = store => Object.fromEntries(Object.keys(store).map(key => [key, store.getItem(key)]));
  return {
    window, keep: window.App.tabKeep,
    set(key, value) {
      if (value === null) window.sessionStorage.removeItem(key); else window.sessionStorage.setItem(key, value);
      window.App.tabKeep.note(key);
    },
    // Closed by its reader, or ended by the system without a word.
    close() { window.dispatchEvent(new window.Event("pagehide")); return all(window.localStorage); },
    killed: () => all(window.localStorage),
    session: () => all(window.sessionStorage),
    signedIn(next) { state.uid = next; window.dispatchEvent(new window.CustomEvent("consensio:auth-state")); },
  };
}
const values = found => Array.from(found, ({ value }) => value);

describe("what a closed tab leaves behind", () => {
  it("goes to the next new tab, once", () => {
    const one = boot({});
    one.set(KEY, "words");
    const local = one.close();
    const two = boot(local);
    expect(values(two.keep.take(KEY))).toEqual(["words"]);
    expect(values(two.keep.take(KEY))).toEqual([]);
    expect(values(boot(two.killed()).keep.take(KEY))).toEqual([]);
  });

  it("stays with a tab that is still open", () => {
    const one = boot({});
    one.set(KEY, "words");
    expect(values(boot(one.killed()).keep.take(KEY))).toEqual([]);
  });

  it("is found by the app even though iOS ended its page without a word", () => {
    const one = boot({}, { native: true });
    one.set(KEY, "words");
    expect(values(boot(one.killed(), { native: true }).keep.take(KEY))).toEqual(["words"]);
  });

  it("is gone once it was sent", () => {
    const one = boot({});
    one.set(KEY, "words");
    one.set(KEY, null);
    expect(values(boot(one.close()).keep.take(KEY))).toEqual([]);
  });

  it("belongs to its account alone, and leaves with it", () => {
    const one = boot({});
    one.set(KEY, "words");
    const local = one.close();
    const other = boot(local, { uid: "u2" });
    expect(values(other.keep.take(KEY))).toEqual([]);
    other.signedIn("u2");
    expect(JSON.stringify(other.killed())).not.toContain("words");
    const out = boot(local);
    out.signedIn("");
    expect(JSON.stringify(out.killed())).not.toContain("words");
  });

  it("ends after seven days", () => {
    const one = boot({});
    one.set(KEY, "words");
    const local = one.close();
    expect(values(boot(local, { ahead: 6 * DAY }).keep.take(KEY))).toEqual(["words"]);
    expect(values(boot(local, { ahead: 8 * DAY }).keep.take(KEY))).toEqual([]);
  });

  it("does not take the words of a tab that was duplicated", () => {
    const one = boot({});
    one.set(KEY, "words");
    // The copy brings the id of the open tab, and closes first.
    const copy = boot(one.killed(), { session: one.session() });
    copy.keep.note(KEY);
    const local = copy.close();
    expect(Object.keys(local).filter(key => key.startsWith("consensio.tab.v1.")).length).toBe(2);
  });

  it("a reload keeps its own and asks nobody", () => {
    const one = boot({});
    one.set(KEY, "words");
    const again = boot(one.close(), { session: one.session() });
    expect(values(again.keep.take(KEY))).toEqual([]);
    expect(values(boot(again.close()).keep.take(KEY))).toEqual(["words"]);
  });
});

describe("drafts after the tab was closed", () => {
  const drafts = ["static/js/composer-drafts.js"];
  const record = list => JSON.stringify({ uid: "u1", drafts: list });

  it("stand in their chats again, and the newest of a chat counts", () => {
    const one = boot({});
    one.set(KEY, record([["new", "a new question"], ["alpha", "older"]]));
    const two = boot(one.close(), { ahead: 1000 });
    two.set(KEY, record([["alpha", "newer"]]));
    const three = boot(two.close(), { ahead: 2000, scripts: drafts });
    expect(three.window.App.composerDrafts.first()).toBe("a new question");
    expect(three.window.App.composerDrafts.marked).toBeTypeOf("function");
    three.window.App.composerDrafts.save();
    expect(JSON.parse(three.session()[KEY]).drafts).toEqual([["alpha", "newer"]]);
  });

  it("a new question waits a day, one for a chat a week", () => {
    const one = boot({});
    one.set(KEY, record([["new", "yesterday's question"], ["alpha", "for alpha"]]));
    const later = boot(one.close(), { ahead: 2 * DAY, scripts: drafts });
    expect(later.window.App.composerDrafts.first()).toBe("");
    later.window.App.composerDrafts.save();
    expect(JSON.parse(later.session()[KEY]).drafts).toEqual([["alpha", "for alpha"]]);
  });
});
