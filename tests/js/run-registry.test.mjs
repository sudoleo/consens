import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function bootRegistry() {
  const user = {
    uid: "user-a",
    getIdToken: vi.fn(async () => "token-a")
  };
  const harness = loadScripts(["static/js/run-registry.js"], {
    before(window) {
      window.App = {
        authState: {
          uid: user.uid,
          generation: 7,
          snapshot: () => ({ uid: user.uid, generation: 7 })
        }
      };
      window.auth = { currentUser: user };
    }
  });
  return { ...harness, user, registry: harness.window.App.runRegistry };
}

function spec(question, extra = {}) {
  return {
    question,
    mode: "Standard",
    config: {
      agentMode: true,
      providers: [{ provider: "OpenAI", modelId: "gpt-test" }]
    },
    bookmarkId: `bookmark-${question.toLowerCase()}`,
    ...extra
  };
}

it("accepts a refused message in a new chat even within the double-click interval", () => {
  const { window, registry } = bootRegistry();
  window.Date.now = () => 1000;
  expect(registry.claimStartAction("Same message")).toBe(true);
  expect(registry.claimStartAction("Same message")).toBe(false);
  registry.clearVisible({ unasked: true });
  expect(registry.claimStartAction("Same message")).toBe(false);
  registry.clearVisible();
  expect(registry.claimStartAction("Same message")).toBe(true);
  expect(registry.claimStartAction("Same message")).toBe(false);
});

describe("App.runRegistry", () => {
  it("no longer shows a chat by its own run once the chat went on elsewhere", () => {
    const { registry } = bootRegistry();
    const answered = (bookmarkId, turn) => {
      const run = registry.create(spec("Agent", { bookmarkId, config: { executionMode: "agent" } }));
      run.consensus.completedTurn = { turn_id: turn };
      registry.setStatus(run.runId, "succeeded");
      return run;
    };
    const left = answered("left", "t1"), other = answered("other", "t2"), shown = answered("shown", "t3");
    registry.outrun("left", { turn: "t1" });
    registry.outrun("left", { request: left.requestIdentity, turn: "t9" });
    registry.outrun("left", {});
    expect(registry.findByBookmarkId("left")).toBe(left); // its own answer, and one nobody names
    registry.outrun("left", { request: "elsewhere", turn: "t9" });
    expect(registry.findByBookmarkId("left")).toBe(null);
    expect(registry.findByBookmarkId("other")).toBe(other);
    registry.outrun("");
    expect(registry.findByBookmarkId("other")).toBe(null);
    expect(registry.findByBookmarkId("shown")).toBe(shown); // on screen, whoever says it asks again
    expect(registry.findByBookmarkId("left")).toBe(null);
    // A receipt can arrive on the current chat just before another chat
    // opens. An in-place refresh then steps aside, but the cached run is old.
    registry.outrun("shown", { request: "from-the-outbox" });
    expect(registry.visible()).toBe(shown);
    expect(answered("left", "t10")).toBe(registry.findByBookmarkId("left"));
    expect(registry.findByBookmarkId("shown")).toBe(null);
  });

  it("bounds saved Agent snapshots without dropping unsaved or other pipeline results", () => {
    const { registry, dom } = bootRegistry();
    const legacy = registry.create(spec("Legacy"));
    registry.setStatus(legacy.runId, "succeeded");
    const failed = registry.create(spec("Failed", { config: { executionMode: "agent" } }));
    registry.setStatus(failed.runId, "failed");
    function saved(bookmarkId) {
      const run = registry.create(spec("Agent", { bookmarkId, config: { executionMode: "agent" } }));
      run.bookmark.status = "succeeded";
      registry.setStatus(run.runId, "succeeded");
      registry.setCompletedBasis(run.runId, { runId: run.runId, bookmarkId, chatId: bookmarkId, question: "Q", consensus: "A", executionMode: "agent" });
      return run;
    }
    for (let i = 0; i < 40; i++) saved("same-chat");
    expect(registry.list()).toHaveLength(3);
    expect(registry.findByBookmarkId("same-chat").runId).toBe(registry.visible().runId);
    for (let i = 0; i < 20; i++) saved(`chat-${i}`);
    expect(registry.list()).toHaveLength(14);
    expect(registry.get(legacy.runId)).toBe(legacy);
    expect(registry.get(failed.runId)).toBe(failed);
    expect(registry.findByBookmarkId("chat-0")).toBe(null); // reload from its saved bookmark
    expect(registry.findByBookmarkId("chat-19")).toBe(registry.visible());
    dom.window.close();
  });

  it("freezes each start snapshot and admits at most two executing runs", () => {
    const { registry, dom } = bootRegistry();
    const mutable = spec("A");
    const runA = registry.create(mutable);
    mutable.config.providers[0].modelId = "changed-after-start";
    const runB = registry.create(spec("B"));

    expect(runA.config.providers[0].modelId).toBe("gpt-test");
    expect(Object.isFrozen(runA.config)).toBe(true);
    expect(Object.isFrozen(runA.config.providers[0])).toBe(true);
    expect(registry.activeCount()).toBe(2);
    expect(() => registry.create(spec("C"))).toThrowError(
      expect.objectContaining({ code: "parallel_limit" })
    );

    registry.setStatus(runA.runId, "succeeded");
    const runC = registry.create(spec("C"));
    expect(runC.runId).not.toBe(runB.runId);
    expect(registry.activeCount()).toBe(2);
    dom.window.close();
  });

  it("leaves the number of runs on the user's own plan to their computer", () => {
    const { registry, dom } = bootRegistry();
    const own = question => spec(question, { config: { agentMode: true, executionMode: "agent", planDevice: "mac" } });
    const start = value => registry.setStatus(registry.create(value).runId, "running");
    for (let number = 0; number < 10; number += 1) start(own(`Own${number}`));
    start(spec("First"));
    start(spec("Second"));
    expect(() => start(spec("Third"))).toThrow();
    start(own("Own10"));
    dom.window.close();
  });

  // One count for everything a person chooses; what goes on by itself leaves it.
  it("counts what is wanted: every choice, and nothing that happens by itself", () => {
    const { registry, dom } = bootRegistry();
    const counted = work => { const before = registry.intent(); work(); return registry.intent() - before; };
    expect(counted(() => registry.create(spec("Asked")))).toBe(1);
    expect(counted(() => registry.showSavedView({ bookmarkId: "b1" }, { bookmarkId: "b1" }))).toBe(1);
    expect(counted(() => registry.clearVisible())).toBe(1);
    expect(counted(() => {
      const run = registry.create(spec("Behind", { background: true, config: { planDevice: "d" } }));
      registry.setStatus(run.runId, "running");
      registry.create(spec("Back", { unasked: true, config: { planDevice: "d" } }));
      registry.setStatus(run.runId, "succeeded");
      registry.clearVisible({ unasked: true });
    })).toBe(0);

    // On its way until it is shown, came to nothing, or the reader stays.
    expect(registry.awaited()).toBe(false);
    registry.choose("b1", () => new Promise(() => {}));
    expect(registry.awaited()).toBe(true);
    registry.failOpening();
    expect(registry.awaited()).toBe(false);
    registry.choose("b1", () => new Promise(() => {}));
    const late = registry.intent();
    registry.stay();
    expect([registry.awaited(), registry.intent() === late]).toEqual([false, false]);
    expect(counted(() => registry.stay())).toBe(0);
    dom.window.close();
  });

  it.each([
    ["false", async () => false], ["nothing", async () => undefined], ["an exception", async () => { throw new Error("no"); }],
    ["true without showing anything", async () => true],
  ])("a choice that ends with %s leaves nothing loading and nobody waiting", async (_, work) => {
    const { registry, dom } = bootRegistry();
    const said = [];
    dom.window.addEventListener("consensio:run-registry-change", event => said.push(event.detail.type));
    // One whose chat loads, and one that came to nothing before that.
    for (const loads of [true, false]) {
      registry.choose("before", async () => { registry.beginOpening("before"); return new Promise(() => {}); });
      const waiting = registry.whenOpened();
      await registry.choose("b1", async wanted => { if (loads) registry.beginOpening("b1"); return work(wanted); }).catch(() => {});
      expect([registry.awaited(), registry.opening(), await waiting]).toEqual([false, "", false]);
      expect(said.at(-1)).toBe("opening-failed");
    }
    dom.window.close();
  });

  it("lets a choice end only itself", async () => {
    const { registry, dom } = bootRegistry();
    let fail;
    const old = registry.choose("a", () => new Promise(resolve => { fail = resolve; }));
    registry.choose("b", async () => { registry.beginOpening("b"); return new Promise(() => {}); });
    fail(false);
    await old;
    expect([registry.awaited(), registry.opening()]).toEqual([true, "b"]);
    // What nobody chose waits for it, and is no choice itself.
    const work = vi.fn(async () => true);
    expect(await registry.choose("c", work, { unasked: true })).toBeUndefined();
    expect(work).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("projects only the selected run while background callbacks keep updating their owner", () => {
    const { registry, dom } = bootRegistry();
    const projections = [];
    registry.setProjector(context => projections.push(context?.runId || null));
    const runA = registry.create(spec("A"));
    const runB = registry.create(spec("B"));
    const countBeforeBackgroundUpdate = projections.length;

    registry.update(runA.runId, context => {
      context.consensus.text = "late A";
    });

    expect(runA.consensus.text).toBe("late A");
    expect(registry.visible().runId).toBe(runB.runId);
    expect(projections).toHaveLength(countBeforeBackgroundUpdate);

    registry.show(runA.runId);
    expect(projections.at(-1)).toBe(runA.runId);
    dom.window.close();
  });

  it("exposes only the selected chat flags and keys used during input and scrolling", () => {
    const { registry, dom } = bootRegistry();
    expect(registry.getSelectedConversationIdentity()).toBeNull();
    registry.selectConversationBasis({
      chatId: "c1", bookmarkId: "b1", turnId: "t1", continuationUnavailable: true,
      currentTurn: { execution_mode: "agent", agent_settings: { google_data: true }, log: ["work"] },
      historyTurns: [{ question: "First" }],
    });
    expect(registry.getSelectedConversationIdentity()).toEqual({
      temporary: false, chatId: "c1", bookmarkId: "b1", turnId: "t1", continuationUnavailable: true, executionMode: "agent", googleData: true,
      said: true, origin: "",
    });
    registry.selectConversationBasis({ chatId: "c2" });
    expect(registry.getSelectedConversationIdentity()).toMatchObject({
      chatId: "c2", continuationUnavailable: false, executionMode: "consensus", googleData: false,
    });
    dom.window.close();
  });

  // A conversation that goes on with a model of the other side (chat-handoff.js).
  it("moves a run to the chat its conversation goes on in, and frees the one it came from", () => {
    const { registry, dom } = bootRegistry();
    const basis = { chatId: "old", bookmarkId: "b_old", title: "Eggs", currentTurn: { turn_id: "t1", consensus: "Seven minutes" } };
    const next = value => registry.create({ ...spec("Next", { config: { planDevice: "d" } }), basis: value, followup: true, historyTurns: [basis.currentTurn] });
    const run = next(basis), there = { ...basis, chatId: "new", bookmarkId: "b_new" };
    expect(() => next(basis)).toThrow(/already running/);
    registry.move(run.runId, there);
    expect(run).toMatchObject({ metadata: { chatId: "new" }, bookmark: { id: "b_new" }, basis: { chatId: "new" } });
    expect(() => next(there)).toThrow(/already running/);
    // Nothing went along: it is the first message of a chat that is still to be made.
    const second = next(basis);
    registry.move(second.runId, { ...basis, chatId: "", bookmarkId: "b_first" });
    expect(second).toMatchObject({ basis: null, historyTurns: [], bookmark: { id: "b_first" } });
    expect(next(basis).basis.chatId).toBe("old");
    dom.window.close();
  });

  // A renamed chat showed its old name in the sidebar
  // while a follow-up ran, because the next run took it from the basis.
  it("gives the open chat's bases the new name of a renamed chat", () => {
    const { registry, dom } = bootRegistry();
    registry.selectConversationBasis({ chatId: "c1", bookmarkId: "b1", question: "First", title: "Old name",
      bookmarkMeta: { id: "b1", title: "Old name" } });
    registry.retitle("b1", "Renamed");
    expect(registry.getSelectedConversationBasis()).toMatchObject({ title: "Renamed", bookmarkMeta: { title: "Renamed" } });
    const run = registry.create(spec("Second", { bookmarkId: "b1", basis: registry.getSelectedConversationBasis() }));
    registry.setCompletedBasis(run.runId, { chatId: "c1", bookmarkId: "b1", question: "Second", title: "Old name" });
    registry.retitle("b1", "New name");
    expect(registry.getSelectedConversationBasis().title).toBe("New name");
    expect(registry.get(run.runId).completedBasis.title).toBe("New name");
    expect(registry.get(run.runId).basis.title).toBe("New name");
    // Another chat keeps its own name.
    registry.retitle("other", "Something else");
    expect(registry.getSelectedConversationBasis().title).toBe("New name");
    dom.window.close();
  });

  // Retitle left a running follow-up its old name; its sidebar
  // row showed it while it ran, and on success it handed the old name on
  // to the next basis (agent-chat.js setCompletedBasis
  // take context.bookmark.title).
  it("gives a running follow-up the new name, which stays after it", () => {
    const { registry, dom, window } = bootRegistry();
    const basis = { chatId: "c1", bookmarkId: "b1", question: "First", title: "Old name",
      bookmarkMeta: { id: "b1", title: "Old name" } };
    registry.selectConversationBasis(basis);
    const run = registry.create(spec("Second", { bookmarkId: "b1", bookmarkTitle: "Old name",
      basis: registry.getSelectedConversationBasis() }));
    registry.setStatus(run.runId, "running");
    const other = registry.create(spec("Elsewhere", { bookmarkId: "b2", bookmarkTitle: "Other chat" }));
    const events = [];
    window.addEventListener("consensio:run-registry-change", event => events.push(event.detail));
    registry.retitle("b1", "Renamed", { source: "user" });
    const live = registry.get(run.runId);
    expect(live.bookmark.title).toBe("Renamed");
    expect(live.bookmark.latestMeta).toMatchObject({ title: "Renamed", title_source: "user" });
    // The run's sidebar row hears of it (run-view.js ensureRunRow).
    expect(events.some(detail => detail.runId === run.runId)).toBe(true);
    expect(registry.get(other.runId).bookmark.title).toBe("Other chat");
    // The follow-up ends: its completed basis takes the run's name.
    registry.setStatus(run.runId, "succeeded");
    registry.setCompletedBasis(run.runId, { chatId: "c1", bookmarkId: "b1", question: "Second",
      title: registry.get(run.runId).bookmark.title });
    registry.show(run.runId);
    expect(registry.getSelectedConversationBasis().title).toBe("Renamed");
    dom.window.close();
  });

  it("keeps execution, visible view, and selected follow-up basis independent", () => {
    const { registry, dom } = bootRegistry();
    const runA = registry.create(spec("A"));
    const runB = registry.create(spec("B"));
    const basis = {
      bookmarkId: "saved-bookmark",
      chatId: "0123456789abcdef0123456789abcdef",
      turnId: "abcdef0123456789abcdef0123456789",
      question: "Saved question",
      consensus: "Saved answer"
    };

    registry.showSavedView({ type: "bookmark", bookmarkId: "saved-bookmark" }, basis);

    expect(registry.visible()).toBeNull();
    expect(registry.activeCount()).toBe(2);
    expect(registry.isExecuting(runA.runId)).toBe(true);
    expect(registry.isExecuting(runB.runId)).toBe(true);
    expect(registry.getSelectedConversationBasis()).toMatchObject(basis);
    dom.window.close();
  });

  it("cancels exactly the addressed run and clearAll aborts the rest", () => {
    const { registry, window, dom } = bootRegistry();
    const runA = registry.create(spec("A"));
    const runB = registry.create(spec("B"));
    const queryA = new window.AbortController();
    const providerA = new window.AbortController();
    const queryB = new window.AbortController();
    const cancelA = vi.fn();
    const cancelB = vi.fn();
    runA.controllers.query = queryA;
    runA.controllers.providers.set("OpenAI", providerA);
    runA.cancelHook = cancelA;
    runB.controllers.query = queryB;
    runB.cancelHook = cancelB;

    expect(registry.cancel(runA.runId, "user")).toBe(true);
    expect(queryA.signal.aborted).toBe(true);
    expect(providerA.signal.aborted).toBe(true);
    expect(queryB.signal.aborted).toBe(false);
    expect(cancelA).toHaveBeenCalledOnce();
    expect(cancelB).not.toHaveBeenCalled();
    expect(runA.status).toBe("canceled");
    expect(runB.status).toBe("starting");

    registry.setStatus(runA.runId, "running");
    registry.setStatus(runA.runId, "succeeded");
    expect(runA.status).toBe("canceled");

    registry.clearAll("logout");
    expect(queryB.signal.aborted).toBe(true);
    expect(cancelB).toHaveBeenCalledOnce();
    expect(registry.list()).toEqual([]);
    expect(registry.activeCount()).toBe(0);
    dom.window.close();
  });

  it("serializes follow-ups per conversation and retains an uncertain-turn fence", () => {
    const { registry, dom } = bootRegistry();
    const basis = {
      key: "chat:0123456789abcdef0123456789abcdef",
      bookmarkId: "bookmark-chat",
      chatId: "0123456789abcdef0123456789abcdef",
      turnId: "abcdef0123456789abcdef0123456789",
      question: "Previous",
      consensus: "Previous answer"
    };
    const first = registry.create(spec("Follow-up 1", { basis, followup: true }));

    expect(() => registry.create(spec("Follow-up 2", { basis, followup: true })))
      .toThrowError(expect.objectContaining({ code: "conversation_busy" }));

    first.keepConversationLock = true;
    registry.setStatus(first.runId, "failed");
    expect(() => registry.create(spec("Follow-up retry", { basis, followup: true })))
      .toThrowError(expect.objectContaining({ code: "conversation_uncertain" }));

    registry.clearAll("test-reset");
    registry.blockBookmarkMutation(basis.bookmarkId);
    expect(() => registry.create(spec("Deleting follow-up", { basis, followup: true })))
      .toThrowError(expect.objectContaining({ code: "bookmark_deleting" }));
    registry.unblockBookmarkMutation(basis.bookmarkId);
    const completed = registry.create(spec("Follow-up completed", { basis, followup: true }));
    registry.setStatus(completed.runId, "succeeded");
    expect(() => registry.create(spec("Next follow-up", { basis, followup: true }))).not.toThrow();
    dom.window.close();
  });

  it("does not let a failed follow-up shadow the last successful bookmark snapshot", () => {
    const { registry, dom } = bootRegistry();
    const bookmarkId = "bookmark-shared";
    const successful = registry.create(spec("Successful", { bookmarkId }));
    registry.setStatus(successful.runId, "succeeded");
    const failed = registry.create(spec("Failed follow-up", { bookmarkId }));
    registry.setStatus(failed.runId, "failed");

    expect(registry.findByBookmarkId(bookmarkId)?.runId).toBe(successful.runId);
    dom.window.close();
  });

  it.each(["canceled", "failed"])("leaves a chat to its saved copy when a later message of it was %s there", status => {
    const { registry, dom } = bootRegistry();
    const bookmarkId = "bookmark-shared";
    const successful = registry.create(spec("Successful", { bookmarkId }));
    registry.setStatus(successful.runId, "succeeded");
    const later = registry.create(spec("Later", { bookmarkId }));
    later.metadata.requestSent = true;
    expect(registry.findByBookmarkId(bookmarkId)).toBe(later);
    registry.setStatus(later.runId, status);
    expect(registry.findByBookmarkId(bookmarkId)).toBe(null);

    const next = registry.create(spec("Next", { bookmarkId }));
    registry.setStatus(next.runId, "succeeded");
    expect(registry.findByBookmarkId(bookmarkId)).toBe(next);
    dom.window.close();
  });

  // The server saves such a chat only once it has closed the turn.
  it("shows a chat's stopped first message by its run, which knows all of the chat", () => {
    const { registry, dom } = bootRegistry();
    const bookmarkId = "bookmark-first";
    const first = registry.create(spec("First", { bookmarkId }));
    first.metadata.requestSent = true;
    registry.setStatus(first.runId, "canceled");
    expect(registry.findByBookmarkId(bookmarkId)).toBe(first);

    const resumed = registry.create(spec("Resumed", { bookmarkId: "bookmark-resumed" }));
    Object.assign(resumed.metadata, { requestSent: true, historyMissing: true });
    registry.setStatus(resumed.runId, "canceled");
    expect(registry.findByBookmarkId("bookmark-resumed")).toBe(null);
    dom.window.close();
  });

  it.each([["before it", false], ["with its own message already", true]])("lets a run picked up after a reload go on in its saved chat (saved %s)", (_, own) => {
    const { registry, dom } = bootRegistry();
    const chatId = "c".repeat(32), turn = n => ({ id: `t${n}`, turn_id: `t${n}`, question: `Q${n}`, consensus: `A${n}`, client_request_id: `r${n}` });
    const run = registry.create(spec("Now", { bookmarkId: "b", requestIdentity: "now", background: true, metadata: { chatId, historyMissing: true } }));
    registry.setStatus(run.runId, "running");
    const mine = { ...turn(3), client_request_id: "now" };
    registry.showSavedView({ type: "bookmark", bookmarkId: "b" }, { bookmarkId: "b", chatId, turnId: own ? "t3" : "t2", question: own ? "Q3" : "Q2",
      currentTurn: own ? mine : turn(2), historyTurns: own ? [turn(1), turn(2)] : [turn(1)] });
    expect(registry.goOnFromSaved(run.runId)).toBe(true);
    registry.show(run.runId);
    expect([run.historyTurns.map(item => item.id), run.basis.currentTurn.id, run.basis.question, run.basis.historyTurns.map(item => item.id)])
      .toEqual([["t1", "t2"], "t2", "Q2", ["t1"]]);
    // Like any other run of its chat: found while it runs and once it has ended.
    registry.setStatus(run.runId, "succeeded");
    expect(registry.findByBookmarkId("b")).toBe(run);
    dom.window.close();
  });

  it("owns costly post-actions under the same admission and logout boundary", () => {
    const { registry, window, dom } = bootRegistry();
    const runA = registry.create(spec("Action A"));
    const runB = registry.create(spec("Action B"));
    expect(() => registry.beginAction({
      key: "resolve:one",
      ownerRunId: runA.runId,
      bookmarkId: runA.bookmark.id
    })).toThrowError(expect.objectContaining({ code: "parallel_limit" }));

    registry.setStatus(runA.runId, "succeeded");
    const controller = new window.AbortController();
    const action = registry.beginAction({
      key: "resolve:one",
      ownerRunId: runA.runId,
      bookmarkId: runA.bookmark.id,
      controller
    });
    expect(registry.activeCount()).toBe(2);
    expect(() => registry.beginAction({
      key: "resolve:one",
      ownerRunId: runA.runId,
      bookmarkId: runA.bookmark.id
    })).toThrowError(expect.objectContaining({ code: "action_busy" }));

    registry.clearAll("logout");
    expect(controller.signal.aborted).toBe(true);
    expect(registry.snapshot().actions).toEqual([]);
    expect(action.actionId).toMatch(/^action_/);
    dom.window.close();
  });
});
