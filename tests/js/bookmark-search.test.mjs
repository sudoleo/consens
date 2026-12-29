/**
 * Bookmark search in the sidebar.
 *
 * Loaded chats can be searched while more metadata is on its way.
 * The handler reads the field after that await: filtering by the
 * term read BEFORE it, a slow first load finishing after the person had typed
 * on left the list filtered by an older term.
 */

import { describe, expect, it, vi } from "vitest";

import { bootApp, settle } from "./helpers/appBoot.mjs";

const BODY = `
  <button id="toggleSidebarButton" class="sidebar-toggle" type="button"></button>
  <aside class="sidebar">
    <div class="sidebar-head">
      <button id="newRunButton" type="button"></button>
      <button id="bookmarkSearchTrigger" type="button" aria-expanded="false"></button>
      <button id="sidebarToggleInner" type="button"></button>
      <div class="sidebar-search-box"><input id="chatSearch" type="search"></div>
    </div>
    <div class="sidebar-section bookmarks-section">
      <div id="bookmarksContainer">
        <div class="bookmark" data-id="a"><p>Alpha question</p></div>
        <div class="bookmark" data-id="b"><p>Beta question</p></div>
        <div class="bookmark" data-id="c"><p>Alphabet soup</p></div>
      </div>
    </div>
  </aside>
  <input id="reasoningToggle" type="checkbox">
  <textarea id="questionInput"></textarea>
  <button id="sendButton" type="button"></button>
  <input id="openrouterKey">
`;

function visibleIds(document) {
  return Array.from(document.querySelectorAll("#bookmarksContainer .bookmark"))
    .filter((row) => row.style.display !== "none")
    .map((row) => row.dataset.id);
}

function type(window, input, value) {
  input.value = value;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

describe("bookmark search", () => {
  it("filters a loaded list once, with bounded metadata reads per row", async () => {
    const { window, document } = await bootApp({ body: BODY });
    const container = document.getElementById("bookmarksContainer");
    let reads = 0;
    const count = 60;
    window.bookmarksData = Array.from({ length: count }, (_, i) => {
      const id = "row-" + i;
      const row = document.createElement("div");
      row.className = "bookmark";
      row.dataset.id = id;
      container.append(row);
      return { get id() { reads++; return id; }, query: i === 47 ? "Unique question" : "Question" };
    });
    await settle(window);
    reads = 0;
    window.loadAllBookmarkMetadata = () => null;
    const filter = vi.spyOn(window, "filterBookmarks");
    const input = document.getElementById("chatSearch");
    type(window, input, "unique");
    await settle(window);
    expect(visibleIds(document)).toEqual(["row-47"]);
    expect(filter).toHaveBeenCalledTimes(1);
    expect(reads).toBeLessThan(count * 5);
    expect(input.hasAttribute("aria-busy")).toBe(false);
    window.close();
  });

  it("filters by the current term after a slow metadata load, not by the term it started with", async () => {
    const { window, document, errors } = await bootApp({ body: BODY });
    let finishFirstLoad;
    const firstLoad = new Promise((resolve) => { finishFirstLoad = resolve; });
    window.loadAllBookmarkMetadata = vi.fn()
      .mockReturnValueOnce(firstLoad)
      .mockResolvedValue(undefined);
    const input = document.getElementById("chatSearch");

    type(window, input, "alpha");
    expect(visibleIds(document)).toEqual(["a", "c"]);
    expect(input.getAttribute("aria-busy")).toBe("true");
    type(window, input, "beta");
    await settle(window);
    expect(visibleIds(document)).toEqual(["b"]);

    // The first, slow load finishes last. Its handler must not bring back
    // the "alpha" filter the person has already typed past.
    finishFirstLoad();
    await settle(window);
    expect(input.hasAttribute("aria-busy")).toBe(false);
    expect(visibleIds(document)).toEqual(["b"]);
    expect(errors).toEqual([]);
    window.close();
  });

  it("holds the empty state until all pages arrive and skips hidden titles with ArrowDown", async () => {
    const { window, document } = await bootApp({ body: BODY });
    const input = document.getElementById("chatSearch");
    let finish;
    window.loadAllBookmarkMetadata = () => new Promise(resolve => { finish = resolve; });
    type(window, input, "delta");
    // Text hits can come back before the sidebar has loaded the row.
    window.filterBookmarks("delta");
    expect(document.getElementById("bookmarksSearchEmpty")).toBeNull();
    finish();
    await settle(window);
    expect(document.getElementById("bookmarksSearchEmpty").hidden).toBe(false);
    window.loadAllBookmarkMetadata = async () => {};
    type(window, input, "beta");
    await settle(window);
    const titles = document.querySelectorAll(".bookmark > p");
    titles.forEach(title => {
      title.tabIndex = 0;
      title.setAttribute("role", "button");
      title.getClientRects = () => title.parentElement.style.display === "none" ? [] : [{}];
    });
    input.focus();
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", isComposing: true }));
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(document.activeElement).toBe(titles[1]);
    window.close();
  });

  it("shows every row again when the field is cleared while a load is pending", async () => {
    const { window, document } = await bootApp({ body: BODY });
    let finishLoad;
    window.loadAllBookmarkMetadata = vi.fn(() => new Promise((resolve) => { finishLoad = resolve; }));
    const input = document.getElementById("chatSearch");

    type(window, input, "alpha");
    type(window, input, "");
    expect(visibleIds(document)).toEqual(["a", "b", "c"]);
    finishLoad();
    await settle(window);
    expect(visibleIds(document)).toEqual(["a", "b", "c"]);
    window.close();
  });

  // The field lies over New chat's row. Left empty it must give the row
  // back when the focus goes on, also to the panel glyph in the same head;
  // with a term in it the filtered list keeps its field.
  it("gives the head's row back when the focus leaves an empty field, and keeps a term", async () => {
    const { window, document } = await bootApp({ body: BODY });
    window.loadAllBookmarkMetadata = vi.fn().mockResolvedValue(undefined);
    const head = document.querySelector(".sidebar-head");
    const trigger = document.getElementById("bookmarkSearchTrigger");
    const input = document.getElementById("chatSearch");
    const leave = async () => {
      document.getElementById("sidebarToggleInner").focus();
      await new Promise(resolve => window.setTimeout(resolve, 0));
    };

    trigger.click();
    input.focus();
    expect(head.classList.contains("is-searching")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await leave();
    expect(head.classList.contains("is-searching")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.click();
    input.focus();
    type(window, input, "alpha");
    await settle(window);
    await leave();
    expect(head.classList.contains("is-searching")).toBe(true);
    expect(visibleIds(document)).toEqual(["a", "c"]);
    window.close();
  });
});

it("checks each text hit for deletion once across a long list", async () => {
  const { window, document } = await bootApp({ body: BODY });
  const container = document.getElementById("bookmarksContainer");
  const results = Array.from({ length: 60 }, (_, i) => {
    const row = container.querySelector(".bookmark").cloneNode(true);
    row.dataset.id = "hit-" + i;
    container.append(row);
    return { bookmark_id: row.dataset.id, match: "espresso" };
  });
  window.auth = { currentUser: { getIdToken: async () => "token" } };
  window.fetch = async () => ({ ok: true, json: async () => ({ results }) });
  window.App.chatSearch.look("espresso");
  await vi.waitFor(() => expect(window.App.chatSearch.asking()).toBe(false));
  const canWrite = vi.fn(id => id !== "hit-0");
  window.App.bookmarkUi = { canWrite };
  window.filterBookmarks("espresso");
  expect(visibleIds(document)).toHaveLength(59);
  expect(canWrite).toHaveBeenCalledTimes(results.length);
  await settle(window);
  window.close();
});

it("filters once when several keystrokes share a metadata load", async () => {
  const { window, document } = await bootApp({ body: BODY });
  const input = document.getElementById("chatSearch");
  const load = Promise.withResolvers();
  window.loadAllBookmarkMetadata = () => load.promise;
  const filter = vi.spyOn(window, "filterBookmarks");
  for (const word of ["a", "al", "alp", "alph", "alpha"]) type(window, input, word);
  expect(visibleIds(document)).toEqual(["a", "c"]);
  filter.mockClear();
  load.resolve(true);
  await settle(window);
  expect(input.hasAttribute("aria-busy")).toBe(false);
  expect(filter).toHaveBeenCalledTimes(1);
  window.close();
});
