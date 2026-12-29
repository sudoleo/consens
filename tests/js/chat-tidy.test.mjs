/** Settling every old chat at once (static/js/chat-tidy.js): which ones, and only after a yes. */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 11, 26, 15, 0).getTime();
const ago = (days) => new Date(NOW - days * 864e5).toISOString();
let open = null;
afterEach(() => { open?.close(); open = null; });

function boot(metas, { agrees = true, pages = [], loads = true } = {}) {
  const said = { settled: [], asked: [], toasts: [], popups: [] };
  const { window } = loadScripts(["static/js/chat-tidy.js"], {
    before(win) {
      win.bookmarksData = metas;
      win.Date.now = () => NOW;
      win.auth = { currentUser: { uid: "account" } };
      win.loadAllBookmarkMetadata = async () => { if (loads) win.bookmarksData = metas.concat(pages.splice(0)); return loads; };
      win.App = Object.assign(win.App || {}, {
        t: (text, { n } = {}) => text.replace("{n}", n),
        chatList: { toTime: (value) => (value ? new win.Date(value).getTime() : null) },
        bookmarkUi: { hasMore: () => pages.length > 0, canSettle: (id) => id !== "busy", settleChats: async (ids) => { said.settled.push(ids); } },
        connectTasks: { front: () => "open", get: (id) => (id === "asks" ? { state: "asking" } : null) },
        connectChats: { hasMore: () => false, isAway: (id) => id === "away" },
        confirm: vi.fn(async (question) => { said.asked.push(question.title); return agrees; }),
        toast: ({ message }) => said.toasts.push(message), showPopup: (message) => said.popups.push(message),
      });
    },
  });
  open = window;
  return { window, said };
}

describe("settling every old chat", () => {
  it("takes what nobody used for a week, from every page, and leaves what needs somebody", async () => {
    const chat = (id, days, more) => ({ id, timestamp: ago(days), ...more });
    const { window, said } = boot([chat("new", 6), chat("old", 8), chat("pin", 30, { pinned: true }), chat("unread", 30, { news: "done" }),
      chat("snoozed", 30, { snooze_until: NOW + 1000 }), chat("open", 30), chat("busy", 30), chat("asks", 30), chat("away", 30), { id: "undated" }], { pages: [chat("older", 400)] });
    await window.App.chatTidy.open();
    expect(said.asked).toEqual(["Settle 2 old chats?"]);
    expect(said.settled).toEqual([["old", "older"]]);
  });

  it("settles nothing without a yes, and says so where there is nothing to settle", async () => {
    const no = boot([{ id: "old", timestamp: ago(8) }], { agrees: false });
    await no.window.App.chatTidy.open();
    expect([no.said.asked, no.said.settled]).toEqual([["Settle 1 old chat?"], []]);
    no.window.close();
    const none = boot([{ id: "new", timestamp: ago(1) }]);
    await none.window.App.chatTidy.open();
    expect([none.said.asked, none.said.toasts]).toEqual([[], ["There are no old chats to settle."]]);
  });

  it("only settles chats in the confirmation that are still eligible", async () => {
    const approval = Promise.withResolvers();
    const { window, said } = boot([{ id: "before", timestamp: ago(7) }, { id: "old", timestamp: ago(9) },
      { id: "pinned-later", timestamp: ago(8) }], { agrees: approval.promise });
    const tidy = window.App.chatTidy.open();
    await vi.waitFor(() => expect(said.asked).toEqual(["Settle 2 old chats?"]));
    window.Date.now = () => NOW + 10000;
    window.bookmarksData[2].pinned = true;
    approval.resolve(true);
    await tidy;
    expect(said.settled).toEqual([["old"]]);
  });

  it("does not call a part of the list all of it", async () => {
    const { window, said } = boot([{ id: "old", timestamp: ago(8) }], { pages: [{ id: "older", timestamp: ago(400) }], loads: false });
    await window.App.chatTidy.open();
    expect([said.asked, said.popups]).toEqual([[], ["Your chats couldn’t be loaded. Try again."]]);
  });
});
