import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const fixture = JSON.parse(readFileSync("ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/entrance.json", "utf8"));

function page({ start = true, known = true, state = "complete", reaches = true, shown = "", opening = null, seeking = false } = {}) {
  let view = "chat";
  let isStart = start;
  const auth = { known, uid: "u1" };
  const calls = { later: vi.fn(), open: vi.fn(), ask: vi.fn(), add: vi.fn(), focus: vi.fn(() => true), started: vi.fn(() => { isStart = true; }) };
  const { window, document } = loadScripts(["static/js/native-entry.js"], {
    body: `<button id="newRunButton"></button><textarea id="questionInput"></textarea>`,
    before(window) {
      Object.defineProperty(window.document, "readyState", { value: state });
      window.document.addEventListener("DOMContentLoaded", event => { if (event.isTrusted) event.stopImmediatePropagation(); });
      window.App = {
        native: { pickedFile: file => ({ name: file.name }) },
        nativeNavigation: { current: () => view, reach: target => { if (reaches) view = target; return reaches; } },
        nativeChat: { focus: calls.focus },
        composer: { isStartScreen: () => isStart },
        composerInvite: { ask: calls.ask },
        attachments: { add: calls.add },
        authState: auth, chatAddress: { afterSignIn: calls.later },
        runRegistry: { visible: () => shown ? { bookmark: { id: shown } } : null, opening: () => opening, seeking: () => seeking },
      };
      window.openBookmark = calls.open;
      window.document.getElementById("newRunButton").addEventListener("click", calls.started);
    },
  });
  return {
    ...calls, view: () => view,
    enter: detail => !window.dispatchEvent(new window.CustomEvent(fixture.event, { cancelable: true, detail })),
    async loaded() {
      document.dispatchEvent(new window.Event("DOMContentLoaded"));
      await new Promise(resolve => setTimeout(resolve, 5));
    },
    async signIn(uid = "u1") {
      auth.uid = uid;
      auth.known = true;
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state"));
      await new Promise(resolve => setTimeout(resolve, 5));
    },
  };
}

describe("a way into the iPhone app from outside", () => {
  it("puts the question into a new chat, and leaves an empty start as it is", () => {
    const thread = page({ start: false });
    expect(thread.enter(fixture.ask)).toBe(true);
    expect(thread.started).toHaveBeenCalledOnce();
    expect(thread.ask).toHaveBeenCalledWith(fixture.ask.question);
    const start = page();
    expect(start.enter({ view: "new" })).toBe(true);
    expect(start.started).not.toHaveBeenCalled();
    expect(start.focus).toHaveBeenCalledOnce();
  });

  it("opens the places of the icon's menu, and no other", () => {
    const p = page();
    for (const view of ["history", "watches"]) {
      expect(p.enter({ view })).toBe(true);
      expect(p.view()).toBe(view);
    }
    expect(p.enter({ view: "admin" })).toBe(false);
    expect(p.enter(null)).toBe(false);
  });

  it("leaves the way to the app when something on the page waits for an answer", () => {
    const p = page({ reaches: false });
    expect(p.enter(fixture.ask)).toBe(false);
    expect(p.ask).not.toHaveBeenCalled();
  });

  it("keeps what arrives before the page is wired, and a file until the account is known", async () => {
    const p = page({ state: "loading", known: false });
    expect(p.enter(fixture.files)).toBe(true);
    expect(p.add).not.toHaveBeenCalled();
    await p.loaded();
    expect(p.add).not.toHaveBeenCalled();
    await p.signIn();
    expect(p.add.mock.calls).toEqual([[[{ name: "report.pdf" }], "opened"]]);
    expect(p.focus).not.toHaveBeenCalled();
  });

  it("takes a waiting chat over another chat on resume and after a cold start", async () => {
    const target = { view: "chat", chat: "pc_0011223344556677_" + "a".repeat(32) };
    const warm = page({ shown: "other" });
    expect(warm.enter(target)).toBe(true);
    expect(warm.open.mock.calls).toEqual([[target.chat]]);
    const cold = page({ state: "loading", known: false });
    expect(cold.enter(target)).toBe(true);
    await cold.loaded();
    expect(cold.open).not.toHaveBeenCalled();
    await cold.signIn();
    expect(cold.open.mock.calls).toEqual([[target.chat]]);
  });

  it("keeps the tapped chat through an expired session", async () => {
    const p = page({ known: false });
    p.enter(fixture.chat);
    await p.signIn("");
    expect(p.open).not.toHaveBeenCalled();
    expect(p.later.mock.calls).toEqual([[fixture.chat.chat]]);
  });

  it("only follows the last tap while the phone is learning the account", async () => {
    const p = page({ known: false });
    p.enter(fixture.chat);
    p.enter({ view: "chat", chat: "last" });
    await p.signIn();
    expect(p.open.mock.calls).toEqual([["last"]]);
    const q = page({ known: false });
    q.enter(fixture.chat);
    q.enter(fixture.ask);
    await q.signIn();
    expect(q.open).not.toHaveBeenCalled();
  });

  it("honors a tap on the visible chat while a different choice is pending", () => {
    for (const pending of [{ opening: "other" }, { seeking: true }]) {
      const p = page({ shown: fixture.chat.chat, ...pending });
      p.enter(fixture.chat);
      expect(p.open.mock.calls).toEqual([[fixture.chat.chat]]);
    }
  });

  it("opens a notification's chat once the account is known, unless it is on screen", async () => {
    const p = page({ known: false });
    expect(p.enter(fixture.chat)).toBe(true);
    expect(p.open).not.toHaveBeenCalled();
    await p.signIn();
    expect(p.open.mock.calls).toEqual([[fixture.chat.chat]]);
    for (const there of [page({ shown: fixture.chat.chat }), page({ opening: fixture.chat.chat })]) {
      expect(there.enter(fixture.chat)).toBe(true);
      expect(there.open).not.toHaveBeenCalled();
    }
    expect(page().enter({ view: "chat", chat: "../admin" })).toBe(false);
  });
});
