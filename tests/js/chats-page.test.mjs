import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function boot({ result = false } = {}) {
  const local = { online: false, id: "mac", name: "Mac" };
  const chat = { title: "Rome", id: "rome" };
  const { window, document } = loadScripts(["static/js/connect-search.js", "static/js/chat-search.js", "static/js/chats-page.js"], {
    body: `<main id="chatsPage"><input id="chatsPageSearch"><p id="chatsPageEmpty"></p>
      <div id="chatsPageBody"></div><button id="chatsPageMore"></button><button id="chatsPageTidy"></button></main>`,
    before(w) {
      w.__consensioAuthState = { known: true };
      w.auth = { currentUser: { getIdToken: async () => "token" } };
      w.bookmarksData = [];
      w.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ results: [] }) }));
      w.App = {
        chatList: { groupOf: () => null }, bookmarkUi: { hasMore: () => false },
        inbox: { subscribe() {}, loadArchives() {}, when: () => "", matching: term => term && result ? [chat] : [] },
        connect: { allowed: () => ["mac"], status: () => "ready", devices: () => [local], knows: () => true,
          chat: () => ({ device: "mac" }), findIn: vi.fn(async () => ({ results: [] })) },
      };
    },
  });
  const input = document.getElementById("chatsPageSearch"), status = document.getElementById("chatsPageEmpty");
  const type = value => { input.value = value; input.dispatchEvent(new window.Event("input")); };
  return { window, document, input, status, retry: status.nextElementSibling, type, local };
}

it("keeps a title match on a failed text search and retries with the same query", async () => {
  const { window, document, type, status, input, retry } = boot({ result: true });
  window.fetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
  type("Rome");
  const row = document.querySelector(".chats-row");
  await vi.waitFor(() => expect(status.textContent).toContain("couldn’t be searched"));
  expect(retry.hidden).toBe(false);
  retry.focus();
  retry.click();
  await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(2));
  expect(retry.hidden).toBe(true);
  expect(input.value).toBe("Rome");
  expect(document.activeElement).toBe(input);
  expect(document.querySelector(".chats-row")).toBe(row);
  expect(status.hidden).toBe(true);
});

it("distinguishes an unreachable computer from a completed search with no hits", async () => {
  const { window, local, type, status, retry } = boot();
  window.bookmarksData.push({ id: "mac-chat" });
  type("Montserrat");
  await vi.waitFor(() => expect(status.textContent).toContain("Mac isn’t reachable"));
  expect(retry.hidden).toBe(false);
  local.online = true;
  retry.click();
  await vi.waitFor(() => expect(status.textContent).toBe("No chats match “Montserrat”"));
  expect(window.App.connect.findIn).toHaveBeenCalledTimes(1);
  expect(retry.hidden).toBe(true);
});
