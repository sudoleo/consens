import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const KEY = "consens.readingPlaces";
const turnKey = (id, rest = "done") => JSON.stringify([id, "A private question", rest]);
let app;
afterEach(() => app?.dom.window.close());

// Two chats of two turns; each turn is 1000px tall, the page as scrolled.
function boot({ session = {}, uid = "u1", native } = {}) {
  const state = { chat: "", run: null, running: "", opening: "", y: 0, uid };
  app = loadScripts(["static/js/reading-place.js"], {
    body: '<main class="container"></main>',
    before(window) {
      for (const [key, value] of Object.entries(session)) (native ? window.localStorage : window.sessionStorage).setItem(key, value);
      window.App = {
        native,
        get authState() { return { uid: state.uid }; },
        runRegistry: {
          opening: () => state.opening, visible: () => state.run,
          isExecuting: runId => state.running === runId,
          getSelectedConversationIdentity: () => (state.chat ? { bookmarkId: state.chat, temporary: state.temporary } : null),
        },
      };
      Object.defineProperty(window, "scrollY", { configurable: true, get: () => state.y });
    },
  });
  const { window, document } = app;
  const changed = () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: {} }));
  const draw = ids => {
    document.querySelector(".container").innerHTML = "";
    ids.forEach((id, index) => {
      const turn = document.createElement("article");
      turn.dataset.turnKey = turnKey(id);
      turn.getClientRects = () => [{}];
      turn.getBoundingClientRect = () => ({ top: index * 1000 + state.above - state.y, bottom: (index + 1) * 1000 + state.above - state.y });
      document.querySelector(".container").append(turn);
    });
  };
  state.above = 0;
  return {
    ...app, state, draw, changed, place: () => window.App.readingPlace,
    // As the registry does it: the event first, then the page.
    show(chat, turns, y = 0) { state.chat = chat; changed(); draw(turns); state.y = y; },
  };
}

describe("the place a chat was read at", () => {
  it("finds the edge in a long chat with folded rows and only measures the target again while settling", () => {
    const { show, place, document, window, state, draw } = boot();
    const ids = Array.from({ length: 256 }, (_, index) => `row-${index}`);
    show("a", ids, 224000);
    const rows = document.querySelectorAll("article");
    let reads = 0;
    for (const [i, row] of rows.entries()) {
      const measure = row.getBoundingClientRect;
      row.getBoundingClientRect = () => { reads++; return measure(); };
      if (i === 128 || (i >= 224 && i < 227)) row.getClientRects = () => [];
    }
    place().leaving("b");
    expect(reads).toBeLessThanOrEqual(9);
    expect(place().turnOf("a", { id: ids.at(-1) })).toBe("row-227");
    show("b", ["other"]);
    show("a", ids);
    const calls = [];
    window.App.followup = { stand: id => calls.push(id) };
    const top = place().take();
    expect(top()).toBe(224000);
    state.above = 14;
    expect(top()).toBe(224014);
    expect(calls).toEqual(["row-227"]);
    // The full conversation replaces the cached one during opening.
    draw(ids.slice(220));
    expect(top()).toBe(4014);
    expect(calls).toEqual(["row-227", "row-227"]);
  });

  it("keeps the absolute position if every turn is hidden", () => {
    const { show, place, document } = boot();
    show("a", ["first", "last"], 315);
    for (const row of document.querySelectorAll("article")) row.getClientRects = () => [];
    show("b", ["other"]);
    show("a", ["first", "last"]);
    expect(place().take()()).toBe(315);
  });

  it("is there again when the chat is opened again, and only once", () => {
    const { show, place, state } = boot();
    show("a", ["a1", "a2"], 1300);
    expect(place().take()).toBeNull();
    show("b", ["b1"]);
    show("a", ["a1", "a2"]);
    const top = place().take();
    expect(top()).toBe(1300);
    // Something above grew: the same words stand at the same height.
    state.above = 200;
    expect(top()).toBe(1500);
    expect(place().take()).toBeNull();
  });

  it("gives way to an answer that came since", () => {
    const { show, place, state } = boot();
    show("a", ["a1", "a2"], 300);
    show("b", ["b1"]);
    show("a", ["a1", "a2", "a3"]);
    expect(place().take()).toBeNull();
  });

  it("gives way to an answer that was still being written, and stays while it is", () => {
    const { show, place, state } = boot();
    const run = { runId: "r", config: {}, basis: null, bookmark: { id: "a" } };
    const leaveAndReturn = finished => {
      state.run = run; state.running = "r";
      show("a", ["a1"], 300);
      state.run = null; show("b", ["b1"]);
      if (finished) state.running = "";
      state.run = run; show("a", ["a1"]);
      return place().take();
    };
    expect(leaveAndReturn(false)()).toBe(300);
    expect(leaveAndReturn(true)).toBeNull();
  });

  it("is still good once the answer that was read has been checked", () => {
    const { show, place, document } = boot();
    show("a", ["a1", "a2"], 1300);
    show("b", ["b1"]);
    show("a", ["a1", "a2"]);
    document.querySelectorAll("[data-turn-key]")[1].dataset.turnKey = turnKey("a2", "checked");
    expect(place().take()()).toBe(1300);
  });

  it("is kept where the page is drawn before the registry says so", () => {
    const { show, place, state, draw, changed } = boot();
    show("a", ["a1", "a2"], 1300);
    place().leaving("b");
    draw(["b1"]); state.y = 0; state.chat = "b"; changed();
    show("a", ["a1", "a2"]);
    expect(place().take()()).toBe(1300);
  });

  it("survives a visit to Watches, from where another chat was opened", () => {
    const { show, place, state } = boot();
    show("a", ["a1", "a2"], 1300);
    place().aside(true);
    state.y = 0;
    place().leaving("b");
    show("b", ["b1"]);
    show("a", ["a1", "a2"]);
    expect(place().take()()).toBe(1300);
  });

  it("does not mistake the top of a chat behind project updates for a place read", () => {
    const { show, place, document } = boot();
    place().aside(true);
    document.body.classList.add("is-watch-view");
    show("lead", ["a1", "a2"]);
    document.body.classList.remove("is-watch-view");
    place().leaving("worker");
    show("worker", ["b1"]);
    show("lead", ["a1", "a2"]);
    expect(place().take()).toBeNull();
  });

  it("survives a reload, without a word of the chat, for the same account", () => {
    const first = boot();
    first.show("a", ["a1", "a2"], 1300);
    first.window.dispatchEvent(new first.window.Event("pagehide"));
    const stored = first.window.sessionStorage.getItem(KEY);
    expect(stored).not.toContain("private");
    first.dom.window.close();

    const again = boot({ session: { [KEY]: stored } });
    expect(again.window.sessionStorage.getItem(KEY)).toBeNull();
    again.show("a", ["a1", "a2"]);
    expect(again.place().take()()).toBe(1300);
    again.dom.window.close();

    const other = boot({ session: { [KEY]: stored }, uid: "u2" });
    other.show("a", ["a1", "a2"]);
    expect(other.place().take()).toBeNull();
  });

  it("outlives the iPhone app, which iOS ends in the background without a word to the page", () => {
    const first = boot({ native: {} });
    let hidden = true;
    Object.defineProperty(first.document, "hidden", { get: () => hidden });
    const turned = () => first.document.dispatchEvent(new first.window.Event("visibilitychange"));
    first.show("a", ["a1", "a2"], 1300);
    turned();
    const stored = first.window.localStorage.getItem(KEY);
    expect(stored).not.toContain("private");
    expect(first.window.sessionStorage.getItem(KEY)).toBeNull();
    // The page lives on after all: its chat was not left and has no place to go back to.
    hidden = false;
    turned();
    expect(first.place().take()).toBeNull();
    first.dom.window.close();

    const again = boot({ session: { [KEY]: stored }, native: {} });
    expect(again.window.localStorage.getItem(KEY)).toBeNull();
    again.show("a", ["a1", "a2"]);
    expect(again.place().take()()).toBe(1300);
  });

  // Without the word it was kept by a page from before: at the end, as most are.
  it.each([[false, 300], [true, null], [undefined, null]])("after a reload during an answer it holds for whoever was further up, not at the end: %s", (end, stands) => {
    const first = boot();
    if (end !== undefined) first.window.App.chatScroll = { atEnd: () => end };
    first.state.run = { runId: "r", config: {}, basis: null, bookmark: { id: "a" } };
    first.state.running = "r";
    first.show("a", ["a1", "client-id"], 300);
    first.window.dispatchEvent(new first.window.Event("pagehide"));
    const stored = first.window.sessionStorage.getItem(KEY).replace(end === undefined ? '"end":false' : "\n", '"was":0');
    first.dom.window.close();
    // Its turn has the computer's id now, and no run of this page follows it yet.
    const again = boot({ session: { [KEY]: stored } });
    again.show("a", ["a1", "a2"]);
    expect(again.place().wasWriting()).toBe(true);
    expect(again.place().take({ running: true })?.() ?? null).toBe(stands);
    expect(again.place().wasWriting()).toBe(false);
    again.dom.window.close();
  });

  it("a tab brought back later was not just reloaded during an answer", () => {
    const first = boot();
    first.state.run = { runId: "r", config: {}, basis: null, bookmark: { id: "a" } };
    first.state.running = "r";
    first.show("a", ["a1"], 300);
    first.window.dispatchEvent(new first.window.Event("pagehide"));
    const stored = first.window.sessionStorage.getItem(KEY).replace(/"reloaded":\d+/, `"reloaded":${Date.now() - 3600000}`);
    first.dom.window.close();
    const again = boot({ session: { [KEY]: stored } });
    again.show("a", ["a1"]);
    expect(again.place().wasWriting()).toBe(false);
    again.dom.window.close();
  });

  it("goes with the account: nothing of it is left after signing out", () => {
    const { show, state, window, place } = boot();
    const auth = uid => { state.uid = uid; window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid } })); };
    show("a", ["a1", "a2"], 1300);
    auth("u1");
    show("b", ["b1"], 200);
    state.uid = "";
    show("", []);
    auth("");
    window.dispatchEvent(new window.Event("pagehide"));
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    auth("u1");
    show("a", ["a1", "a2"]);
    expect(place().take()).toBeNull();
  });

  it("is not kept for a temporary chat", () => {
    const { show, state, window } = boot();
    state.temporary = true;
    show("t", ["t1"], 400);
    window.dispatchEvent(new window.Event("pagehide"));
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });
});
