/**
 * What the account's other tabs and devices do with its chats, as this page
 * hears it (static/js/account-line.js): one line while somebody can see the
 * page, a position to go on from, and a reload only of what is on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const HOUR = 3600_000;

function boot({ from = "e.1", shown = "", held = false } = {}) {
  const lines = [];
  const state = { visibility: "visible", focus: true, shown, turn: "old", runs: [], executing: false, held, compared: { shownChanged: false } };
  const ui = { changed: vi.fn(), goneElsewhere: vi.fn(), refresh: vi.fn(), compare: vi.fn(async () => state.compared) };
  const followRunning = vi.fn();
  const renew = vi.fn(), placedElsewhere = vi.fn();
  const { window, document } = loadScripts(["static/js/account-line.js"], {
    before(win) {
      Object.defineProperty(win.document, "visibilityState", { get: () => state.visibility });
      win.Math.random = () => 0;
      win.document.hasFocus = () => state.focus;
      win.Date = Date;
      win.auth = { currentUser: { uid: "me", getIdToken: async () => "token" } };
      win.fetch = vi.fn((url, options = {}) => new Promise((resolve, reject) => {
        const line = { url, options, open: true, answer: data => resolve({ ok: true, status: 200, json: async () => data }), fail: reject };
        lines.push(line);
        options.signal?.addEventListener("abort", () => { line.open = false; line.end?.(); reject(new Error("aborted")); });
        if (options.method === "POST" || url.includes("wait=1") || state.held) return;
        resolve({ ok: true, status: 200, body: {}, line });
      }));
      win.App = {
        accountLineFrom: { uid: "me", changes: from }, bookmarkUi: ui, chatProjects: { renew, placedElsewhere }, agentChat: { followRunning },
        runRegistry: { list: () => state.runs, opening: () => false, isExecuting: () => state.executing,
          visible: () => state.runs.at(-1) || null,
          getSelectedConversationIdentity: () => (state.shown ? { bookmarkId: state.shown, turnId: state.turn } : null) },
        readEventStream: (response, onEvent, onBytes) => new Promise(resolve => {
          Object.assign(response.line, { end: resolve, say: data => { onBytes(); onEvent("changes", { changes: [], all: false, cursor: "e.2", ...data }); } });
        }),
      };
    },
  });
  const see = visibility => { state.visibility = visibility; document.dispatchEvent(new window.Event("visibilitychange")); };
  return { window, document, state, lines, ui, followRunning, renew, placedElsewhere, see, open: () => lines.filter(line => line.open), line: window.App.accountLine };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const begun = { kind: "run", id: "b_1", chat_id: "c", request: "r", state: "running", turn: { id: "t2", question: "Q", client_request_id: "r" } };

describe("App.accountLine", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("goes on from the position the list was read at, and from what it heard last", async () => {
    const { lines } = boot({ from: "e.7" });
    await settle();
    expect(lines[0].url).toBe("/api/my/changes?after=e.7");
    expect(lines[0].options.headers.Authorization).toBe("Bearer token");
    lines[0].say({ cursor: "e.9" });
    await settle();
    lines[0].end();
    await vi.advanceTimersByTimeAsync(0);
    expect(lines[1].url).toBe("/api/my/changes?after=e.9");
  });

  it("is let go a minute after nobody looks, and taken up again by the next look", async () => {
    const { open, see, lines } = boot();
    await settle();
    lines[0].say({});
    see("hidden");
    await vi.advanceTimersByTimeAsync(59_000);
    expect(open()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(open()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(lines).toHaveLength(1);
    see("visible");
    await settle();
    expect(open()).toHaveLength(1);
  });

  it("replaces a line that died while the page slept, and keeps one that lives", async () => {
    const { lines, see } = boot();
    await settle();
    lines[0].say({});
    see("visible");
    await settle();
    expect(lines).toHaveLength(1);
    vi.setSystemTime(Date.now() + HOUR);
    see("visible");
    await settle();
    expect(lines).toHaveLength(2);
    expect(lines[0].open).toBe(false);
  });

  it("waits longer after each failure, up to a minute", async () => {
    const { window, lines } = boot();
    window.fetch.mockImplementation(async url => { lines.push({ url }); return { ok: false, status: 503 }; });
    lines[0]?.end?.();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.length).toBeLessThan(20);
  });

  it("hears single answers where the network holds a stream back", async () => {
    const { lines, ui } = boot({ held: true });
    await vi.advanceTimersByTimeAsync(6001);
    expect(lines[0].open).toBe(false);
    expect(lines[1].url).toBe("/api/my/changes?after=e.1&wait=1");
    lines[1].answer({ cursor: "e.3", all: false, runs: [], changes: [{ kind: "chat", id: "b_1", gone: true }] });
    await settle();
    expect(ui.goneElsewhere).toHaveBeenCalledWith("b_1");
    expect(lines[2].url).toBe("/api/my/changes?after=e.3&wait=1");
  });

  it("hands on what changed, and reloads only the chat on screen for an answer it lacks", async () => {
    const { lines, ui, renew, placedElsewhere } = boot({ shown: "b_1" });
    await settle();
    const entry = id => ({ id, title: id });
    lines[0].say({ changes: [{ kind: "chat", id: "b_1", bookmark: entry("b_1"), turn: "old" }, { kind: "chat", id: "b_2", bookmark: entry("b_2"), turn: "new" },
      { kind: "projects", id: "projects", projects: [1] }, { kind: "place", id: "c1", project_id: "p_1" }] });
    await settle();
    expect(ui.changed.mock.calls.map(([row]) => row.id)).toEqual(["b_1", "b_2"]);
    expect(renew).toHaveBeenCalledWith([1]);
    expect(placedElsewhere).toHaveBeenCalledWith("c1", "p_1");
    expect(ui.refresh).not.toHaveBeenCalled();
    lines[0].say({ changes: [{ kind: "chat", id: "b_1", bookmark: entry("b_1"), turn: "new" }] });
    await settle();
    expect(ui.refresh.mock.calls).toEqual([["b_1"]]);
  });

  it("lets the chat on screen follow a message asked elsewhere, and no other chat", async () => {
    const { lines, followRunning, line, state } = boot({ shown: "b_1" });
    await settle();
    lines[0].say({ changes: [begun, { ...begun, id: "b_2", request: "r2" }] });
    await settle();
    expect(followRunning.mock.calls).toEqual([[{ chatId: "c", bookmarkId: "b_1", turn: begun.turn, after: true }]]);
    expect(line.elsewhere().map(run => run.id)).toEqual(["b_1", "b_2"]);
    state.runs = [{ requestIdentity: "r", bookmark: { id: "b_1" }, runId: "x" }];
    expect(line.elsewhere().map(run => run.id)).toEqual(["b_2"]);
  });

  it("leaves an answer of this page alone, however it ended", async () => {
    const { lines, state, ui, followRunning } = boot({ shown: "b_1" });
    await settle();
    state.runs = [{ requestIdentity: "r", bookmark: { id: "b_1" }, runId: "x" }];
    lines[0].say({ changes: [begun, { ...begun, state: "over" }, { kind: "chat", id: "b_1", bookmark: { id: "b_1" }, turn: "t2" }] });
    await settle();
    expect(ui.refresh).not.toHaveBeenCalled();
    expect(followRunning).not.toHaveBeenCalled();
  });

  it("compares the list once where the server does not know, and asks again when that failed", async () => {
    const { lines, state, ui } = boot({ shown: "b_1" });
    await settle();
    state.compared = null;
    lines[0].say({ all: true, cursor: "f.5", runs: [] });
    await settle();
    expect(ui.compare).toHaveBeenCalledTimes(1);
    expect(lines[0].open).toBe(false);
    state.compared = { shownChanged: true };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines[1].url).toBe("/api/my/changes?after=e.1");
    lines[1].say({ all: true, cursor: "f.6", runs: [] });
    await settle();
    expect(ui.refresh.mock.calls).toEqual([["b_1"]]);
    lines[1].end();
    await settle();
    expect(lines[2].url).toBe("/api/my/changes?after=f.6");
  });

  it("says that a computer is back, also where the server cannot know whether one is", async () => {
    const { window, lines } = boot();
    const back = vi.fn();
    window.addEventListener("consensio:computer-changed", back);
    await settle();
    lines[0].say({ changes: [{ kind: "place", id: "pc_mac_1", project_id: null }] });
    await settle();
    expect(back).not.toHaveBeenCalled();
    lines[0].say({ changes: [{ kind: "computer", id: "mac" }] });
    await settle();
    expect(back).toHaveBeenCalledTimes(1);
    expect(back.mock.calls[0][0].detail).toEqual({ known: true });
    lines[0].say({ all: true });
    await settle();
    expect(back).toHaveBeenCalledTimes(2);
    expect(back.mock.calls[1][0].detail).toEqual({ known: false });
  });

  it("has the Watches read again when one of them began or is through", async () => {
    const { window, lines } = boot();
    const heard = vi.fn();
    window.addEventListener("consensio:watch-runs", heard);
    await settle();
    lines[0].say({ changes: [{ kind: "computer", id: "mac" }] });
    await settle();
    expect(heard).not.toHaveBeenCalled();
    lines[0].say({ changes: [{ kind: "watches", id: "watches" }] });
    await settle();
    lines[0].say({ all: true });
    await settle();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("compares the list and asks the computers when somebody pulls it down", async () => {
    const { window, ui, state, line } = boot();
    const computers = vi.fn();
    window.addEventListener("consensio:computer-changed", event => computers(event.detail));
    await settle();
    expect(await line.refresh()).toBe(true);
    expect(ui.compare).toHaveBeenCalledTimes(1);
    expect(computers).toHaveBeenCalledWith({ known: true });
    state.compared = null;
    expect(await line.refresh()).toBe(false);
    line.end();
    expect(await line.refresh()).toBe(false);
    expect(ui.compare).toHaveBeenCalledTimes(2);
  });

  it("belongs to one account: a sign-out ends it, and what was on its way is not taken in", async () => {
    const { lines, line, ui, open } = boot();
    await settle();
    const { say } = lines[0];
    line.end();
    say({ changes: [{ kind: "chat", id: "b_1", gone: true }] });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(ui.goneElsewhere).not.toHaveBeenCalled();
    expect(open()).toHaveLength(0);
    line.begin("me", "e.4");
    await settle();
    expect(lines.at(-1).url).toBe("/api/my/changes?after=e.4");
  });

  describe("what the devices are told", () => {
    const seen = lines => lines.filter(line => line.url.endsWith("/seen")).map(line => JSON.parse(line.options.body).chat);

    it("is taken back by the page somebody reads that chat on, once", async () => {
      const { lines } = boot({ shown: "b_1" });
      await settle();
      lines[0].say({ changes: [{ kind: "news", id: "b_1", news: "done" }, { kind: "news", id: "b_2", news: "done" }] });
      await settle();
      expect(seen(lines)).toEqual(["b_1"]);
    });

    it("stands while nobody is there, and goes with the first touch or the way into the chat", async () => {
      const { window, state, lines } = boot({ shown: "b_1" });
      await settle();
      lines[0].say({});
      await vi.advanceTimersByTimeAsync(61_000);
      lines[0].say({ changes: [{ kind: "news", id: "b_1", news: "done" }, { kind: "news", id: "b_2", news: "waiting" }] });
      await settle();
      expect(seen(lines)).toEqual([]);
      window.dispatchEvent(new window.Event("pointermove"));
      await settle();
      expect(seen(lines)).toEqual(["b_1"]);
      state.shown = "b_2";
      window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
      await settle();
      expect(seen(lines)).toEqual(["b_1", "b_2"]);
    });

    it("is not taken back by a window behind another one", async () => {
      const { state, lines } = boot({ shown: "b_1" });
      state.focus = false;
      await settle();
      lines[0].say({ news: { b_1: "done" } });
      await settle();
      expect(seen(lines)).toEqual([]);
    });

    it("goes here too when it was seen elsewhere", async () => {
      const { window, lines } = boot();
      const over = vi.fn();
      window.addEventListener("consensio:news-over", event => over(event.detail.chat));
      await settle();
      lines[0].say({ changes: [{ kind: "news", id: "b_1", news: "" }] });
      await settle();
      expect(over.mock.calls).toEqual([["b_1"]]);
    });
  });

  it("asks again for an answer it could not fetch, once the network is back", async () => {
    const { window, lines, ui } = boot({ shown: "b_1" });
    ui.refresh.mockResolvedValue(false);
    await settle();
    lines[0].say({ changes: [{ kind: "chat", id: "b_1", turn: "new", bookmark: { id: "b_1" } }] });
    await settle();
    expect(ui.refresh).toHaveBeenCalledTimes(1);
    ui.refresh.mockResolvedValue(true);
    window.dispatchEvent(new window.Event("online"));
    await settle();
    expect(ui.refresh).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new window.Event("online"));
    await settle();
    expect(ui.refresh).toHaveBeenCalledTimes(2);
  });
});
