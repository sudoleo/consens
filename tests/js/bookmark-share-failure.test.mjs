import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

/**
 * Share and Watch of a saved chat never end at a dead "Saved consensus
 * unavailable" button: the sidebar menu offers Share
 * only for a chat with a saved answer (a Consensus or an
 * Agent answer), and a preparation the server refuses is shown with the
 * server's reason.
 */
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

function slice(start, end) {
  const from = FIREBASE.indexOf(start);
  return FIREBASE.slice(from, FIREBASE.indexOf(end, from));
}

describe("Share in the chat menu", () => {
  const shareable = Function("window", `${slice("function bookmarkShareable(", "function labelBookmarkMenu(")}
    return bookmarkShareable;`)({ App: { connect: { chat: id => (id === "own" ? {} : null) } } });

  it("is offered for a saved answer only", () => {
    expect(shareable({ id: "c", mode: "Standard", has_consensus: true })).toBe(true);
    // An Agent answer is shared by its turn (share-dialog.js, agent.py).
    expect(shareable({ id: "a", mode: "Agent", has_consensus: true })).toBe(true);
    // A direct comparison has no answer to share.
    expect(shareable({ id: "d", mode: "Standard", has_consensus: false })).toBe(false);
    expect(shareable(undefined)).toBe(false);
    // consens knows no answers of a chat on the user's computer (plan-share.js).
    expect(shareable({ id: "own" })).toBe(true);
  });
});

describe("preparing a saved chat for Share or Watch", () => {
  function harness(response) {
    const { window: app } = loadScripts([]);
    const win = { App: { state: { set: (key, value) => { win[key] = value; } },
                         readJson: app.App.readJson, httpError: app.App.httpError, userError: app.App.userError } };
    const fetch = vi.fn(async () => response);
    const api = Function("window", "auth", "authState", "enqueueBookmarkWrite", "bookmarkWriteAllowed",
      "isCurrentAuthenticatedUser", "fetch", "console",
      `${slice("let bookmarkShareResultVersion = 0;", "function bookmarkModelPresentation(")}
      return { prepareBookmarkShareResult };`)(
      win, { currentUser: { uid: "owner", getIdToken: async () => "token" } }, { generation: 1 },
      (_uid, _generation, _id, job) => job(), () => true, () => true, fetch, { error() {} });
    return { win, api, fetch };
  }
  const refused = (status, body) => ({ ok: false, status, headers: { get: () => null },
                                       text: async () => JSON.stringify(body) });

  it("keeps the server's reason for the dialogs, and forgets it with the chat", async () => {
    const { win, api } = harness(refused(409, { detail: "Bookmark changed. Reopen it before sharing." }));
    api.prepareBookmarkShareResult({ id: "saved", query: "Q", responses: { consensus: "Answer" } });

    expect(await win.resolveCurrentShareResultId()).toBeNull();
    expect(win.currentBookmarkShareResultError).toBe("Bookmark changed. Reopen it before sharing.");
    win.clearPreparedBookmarkShareResult();
    expect(win.currentBookmarkShareResultError).toBe("");
  });

  it("words a refusal without a sentence of its own", async () => {
    const { win, api } = harness({ ok: false, status: 409, headers: { get: () => null }, text: async () => "" });
    api.prepareBookmarkShareResult({ id: "saved", query: "Q", responses: { consensus: "Answer" } });

    expect(await win.resolveCurrentShareResultId()).toBeNull();
    expect(win.currentBookmarkShareResultError).toBe("This chat couldn’t be prepared. Try again.");
  });
});

const SHELL = `
  <dialog id="shareModal" class="modal">
    <div class="modal-content share-modal-content">
      <button type="button" class="close close-button" id="closeShareModal" aria-label="Close dialog"></button>
      <h2 id="shareModalTitle"></h2>
      <div id="shareModalBody"></div>
    </div>
  </dialog>`;
const REASON = "This saved consensus can no longer be shared. Ask the question again to share it.";

function dialogs({ phone = false } = {}) {
  const resolve = vi.fn(async () => null);
  const harness = loadScripts(
    ["static/js/motion.js", "static/js/modal-dialog.js", "static/js/popover.js", "static/js/notices.js",
      "static/js/answer-copy.js", "static/js/answer-share.js", "static/js/share-dialog.js"],
    {
      body: SHELL,
      before(window) {
        window.App = { showPopup: vi.fn(), trackAppEvent: vi.fn() };
        window.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
        window.auth = { currentUser: { uid: "owner", getIdToken: async () => "token" } };
        window.__consensioAuthState = { known: true, uid: "owner" };
        // A reopened saved chat whose preparation the server refuses.
        window.currentBookmarkShareResultContext = { bookmarkId: "saved", versionParts: [] };
        window.resolveCurrentShareResultId = async () => {
          window.currentBookmarkShareResultError = REASON;
          return resolve();
        };
        window.fetch = vi.fn(async () => ({
          ok: true, status: 200, headers: { get: () => null },
          json: async () => ({})
        }));
      }
    }
  );
  return { ...harness, resolve };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("Shared links on a phone", () => {
  it("takes the Share sheet's place with the tap, from where the sheet stands", async () => {
    const { window, document } = dialogs({ phone: true });
    const modal = document.getElementById("shareModal");
    const surface = modal.querySelector(".share-modal-content");
    const closed = vi.fn();
    modal.addEventListener("close", closed);
    surface.getBoundingClientRect = () => ({ top: 420, height: 380 });
    window.openShareDialog();
    expect(modal.dataset.presentation).toBe("sheet");
    const starts = [];
    Object.defineProperty(surface, "offsetHeight", { get: () => {
      starts.push([modal.dataset.presentation, surface.style.getPropertyValue("translate"),
        surface.style.getPropertyValue("transition")]);
      return 0;
    } });
    document.getElementById("shareListLink").click();
    expect(modal.open).toBe(true);
    expect(modal.dataset.presentation).toBe("page");
    expect(document.getElementById("shareModalTitle").textContent).toBe("Shared links");
    expect(starts).toEqual([["page", "0 420px", "none"]]);
    expect(surface.style.cssText).toBe("");
    await settle();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe("a refused preparation in the Share dialog", () => {
  it("Share says why and lets the reader try again", async () => {
    const { window, document, resolve } = dialogs();
    window.openShareDialog();
    await vi.waitFor(() => expect(document.getElementById("shareDialogError").hidden).toBe(false));

    const button = document.getElementById("shareConfirmBtn");
    expect(document.getElementById("shareDialogError").textContent).toBe(REASON);
    expect(button.textContent).toBe("Try again");
    expect(button.disabled).toBe(false);
    expect(document.getElementById("shareModalBody").textContent).not.toContain("unavailable");

    button.click();
    await settle();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(false);
    expect(window.App.showPopup).not.toHaveBeenCalled();
  });

  it("Share offers no button a refusal that stays cannot pass", async () => {
    const { window, document } = dialogs();
    window.currentBookmarkShareResultContext.error = Object.assign(new Error(REASON),
      { name: "HttpError", status: 409, serverMessage: REASON });
    window.openShareDialog();
    await vi.waitFor(() => expect(document.getElementById("shareDialogError").hidden).toBe(false));

    expect(document.getElementById("shareDialogError").textContent).toBe(REASON);
    expect(document.getElementById("shareConfirmBtn").hidden).toBe(true);
  });

  // 429 like a throttle, but no try works before tomorrow.
  it("offers no Try again when the day's shares are used up", async () => {
    const { window, document } = dialogs();
    const LIMIT = "Daily share limit reached. Please try again tomorrow.";
    window.currentBookmarkShareResultContext.error = Object.assign(new Error(LIMIT),
      { name: "HttpError", status: 429, code: "quota_exceeded", serverMessage: LIMIT });
    window.openShareDialog();
    await vi.waitFor(() => expect(document.getElementById("shareDialogError").hidden).toBe(false));

    expect(document.getElementById("shareDialogError").textContent).toBe(LIMIT);
    expect(document.getElementById("shareConfirmBtn").hidden).toBe(true);
  });
});

// The undo of a deleted chat runs out while another chat is open: its
// prepared Share (the row's Share, the pill under its answer) stays.
describe("deleting a chat", () => {
  function deletion(onScreen) {
    const { window: win } = loadScripts([], { base: false, body: '<div class="bookmark" data-id="gone"></div>' });
    win.App = { showPopup: vi.fn() };
    win.bookmarksData = [{ id: "gone" }, { id: "open" }];
    win.currentBookmarkShareResultContext = { bookmarkId: onScreen, versionParts: [] };
    win.clearPreparedBookmarkShareResult = vi.fn();
    const deleteBookmark = Function("window", "document", "getComputedStyle", "matchMedia", "auth", "authState",
      "bookmarkMutationKey", "deletingBookmarks", "deletedBookmarkKeys", "isCurrentAuthenticatedUser",
      "enqueueBookmarkWrite", "fetch", "bookmarkDetailCache", "bookmarkViewCache", "openedBookmarkId",
      "trackAppEvent", "console",
      `const bookmarkChanges = new Map();
      ${slice("function bookmarkChangesOf(", "// The chat as it is now:")}
      ${slice("function forgetDeletedBookmark(", "// Whether an error says")}
      ${slice("async function deleteBookmark(", "window.deleteBookmark = deleteBookmark;")}
      return deleteBookmark;`)(
      win, win.document, element => win.getComputedStyle(element), () => ({ matches: true }),
      { currentUser: { uid: "owner", getIdToken: async () => "token" } }, { generation: 1 },
      (uid, id) => `${uid}:${id}`, new Map(), new Set(), () => true,
      (_uid, _generation, _id, job) => Promise.resolve().then(job),
      async () => ({ ok: true, status: 200, json: async () => ({}) }),
      new Map(), new Map(), onScreen, () => {}, { error() {} });
    return { win, deleteBookmark };
  }

  it("keeps the Share of the chat on screen when another one goes", async () => {
    const { win, deleteBookmark } = deletion("open");
    await deleteBookmark("gone");
    expect(win.bookmarksData.map(item => item.id)).toEqual(["open"]);
    expect(win.clearPreparedBookmarkShareResult).not.toHaveBeenCalled();
  });

  it("forgets the Share of the chat that goes", async () => {
    const { win, deleteBookmark } = deletion("gone");
    await deleteBookmark("gone");
    expect(win.clearPreparedBookmarkShareResult).toHaveBeenCalled();
  });
});
describe("Managing shared links", () => {
  const page = body => ({ ok: true, text: async () => JSON.stringify(body) });
  const active = id => ({ share_id: id, path: "/s/" + id, question: "Page " + id, status: "active" });

  it("finds older links beyond a page of revoked ones, retrying just the missing page", async () => {
    const { window, document } = dialogs();
    window.fetch.mockResolvedValueOnce(page({ shares: [{ status: "revoked" }], has_more: true, next_cursor: "old/1" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page({ shares: [active("a")], has_more: true, next_cursor: "old2" }))
      .mockResolvedValueOnce(page({ shares: [active("a"), active("b")] }));
    window.openShareDialog("list");
    await settle();
    const button = document.querySelector("#shareModalBody button");
    expect(document.querySelector(".share-list-empty")).toBeNull();
    expect(button.textContent).toBe("Load more");
    button.click();
    button.click();
    await settle();
    expect(window.fetch).toHaveBeenCalledTimes(2);
    expect(button.textContent).toBe("Try again");
    button.click();
    await settle();
    expect(document.querySelector(".share-list-title").textContent).toBe("Page a");
    button.click();
    await settle();
    expect([...document.querySelectorAll(".share-list-title")].map(el => el.textContent)).toEqual(["Page a", "Page b"]);
    expect(button.hidden).toBe(true);
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/my/shares", "/api/my/shares?cursor=old%2F1", "/api/my/shares?cursor=old%2F1", "/api/my/shares?cursor=old2"
    ]);
  });

  it("keeps the existing list on a failed continuation and ignores a response after closing", async () => {
    const { window, document } = dialogs();
    let finish;
    window.fetch.mockResolvedValueOnce(page({ shares: [active("a")], has_more: true, next_cursor: "next" }))
      .mockResolvedValueOnce(page({}))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page({ shares: [] }));
    window.openShareDialog("list");
    await settle();
    const more = document.querySelector(".share-list-load");
    more.click();
    await settle();
    expect(more.textContent).toBe("Try again");
    expect(document.querySelector(".share-list-title").textContent).toBe("Page a");
    more.click();
    await settle();
    window.App.sharedModal.close();
    window.openShareDialog("list");
    finish(page({ shares: [active("b")] }));
    await settle();
    expect(document.querySelector(".share-list-empty")).toBeTruthy();
    expect(document.querySelector(".share-list-title")).toBeNull();
  });
});
