// Browser-session owner for independent runs (Agent and Compare).
//
// A RunContext is the authority for every asynchronous callback.  The main
// DOM, the selected bookmark and the compatibility "current" globals are only
// projections of visibleRunId and are never consulted to finish a request.
(function () {
  "use strict";

  window.App = window.App || {};

  // Runs that consens answers. One on the user's own plan (config.planDevice)
  // does not count: their computer lets in as many as it has room for and
  // keeps the others in line (connect/slots.mjs).
  const MAX_ACTIVE_RUNS = 2;
  const MAX_SAVED_AGENT_RUNS = 12;
  const EXECUTING = new Set(["starting", "running"]);
  const TERMINAL = new Set(["succeeded", "failed", "canceled"]);
  const runs = new Map();
  const conversationLocks = new Map();
  const actions = new Map();
  const blockedBookmarkIds = new Set();
  let visibleRunId = null;
  let selectedConversationBasis = null;
  let visibleSavedView = null;
  // The chosen chat whose view still loads. Until it is shown the registry
  // keeps the chat before, which the page only hides: a load that fails gives
  // it back. What is typed or sent meanwhile is meant for the chosen one.
  let openingBookmarkId = "";
  let openingWaiters = [];
  // The one count of what the person wants to see. Every choice (a row, Back,
  // Forward, New chat, Send) raises it at once, before anything is asked, and
  // whoever answers later compares: a changed count means something else is
  // wanted by now. What goes on by itself never raises it (`unasked`). A
  // choice that takes time goes through choose(), which also ends it.
  let intents = 0;
  // The count the view was last decided at. Behind `intents` while a choice
  // is on its way to the screen.
  let decided = 0;
  // The count the chat that loads began at.
  let openingAt = 0;
  let projector = null;
  let sequence = 0;
  let lastStart = { at: 0, message: "" };

  class RunRegistryError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "RunRegistryError";
      this.code = code;
    }
  }

  function randomId() {
    const uuid = globalThis.crypto?.randomUUID?.();
    if (uuid) return `run_${uuid.replace(/-/g, "")}`;
    sequence += 1;
    return `run_${Date.now().toString(36)}_${sequence.toString(36)}_${Math.random().toString(16).slice(2)}`;
  }

  function cloneValue(value) {
    if (value === undefined) return undefined;
    if (typeof globalThis.structuredClone === "function") {
      try { return globalThis.structuredClone(value); } catch (_) {}
    }
    try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
  }

  function cloneAttachments(files = []) {
    const copies = cloneValue(files);
    copies.forEach((copy, index) => window.App.attachments?.copyIdentity?.(files[index], copy));
    return copies;
  }

  function deepFreeze(value, seen = new WeakSet()) {
    if (!value || typeof value !== "object" || seen.has(value)) return value;
    seen.add(value);
    Object.values(value).forEach(item => deepFreeze(item, seen));
    return Object.freeze(value);
  }

  function cleanId(value) {
    return String(value || "").trim();
  }

  function normalizeBasis(value) {
    if (!value || typeof value !== "object") return null;
    const chatId = cleanId(value.chatId || value.chat_id);
    const turnId = cleanId(value.turnId || value.turn_id);
    const bookmarkId = cleanId(value.bookmarkId || value.bookmark_id);
    const basis = {
      key: cleanId(value.key),
      chatId,
      turnId,
      bookmarkId,
      question: String(value.question || ""),
      consensus: String(value.consensus || ""),
      executionMode: value.executionMode === "agent" || value.currentTurn?.execution_mode === "agent"
        || value.currentTurn?.mode === "Agent" ? "agent" : "consensus",
      currentTurn: cloneValue(value.currentTurn || value.current_turn || null),
      historyTurns: cloneValue(value.historyTurns || value.history_turns || []),
      continuationUnavailable: value.continuationUnavailable === true,
      // A temporary chat (temporary-chat.js): its next message stays in it.
      temporary: value.temporary === true,
      // Its first message was stopped before the server said anything: the
      // chat may not exist (agent-chat.js send).
      unopened: cloneValue(value.unopened || null),
      title: String(value.title || value.question || ""),
      bookmarkMeta: cloneValue(value.bookmarkMeta || value.bookmark_meta || null)
    };
    if (!basis.key) {
      if (chatId) basis.key = `chat:${chatId}`;
      else if (bookmarkId) basis.key = `bookmark:${bookmarkId}`;
    }
    return basis;
  }

  function authSnapshot() {
    const state = window.App.authState?.snapshot?.() || window.__consensioAuthState || {};
    const user = window.auth?.currentUser || null;
    return Object.freeze({
      uid: user?.uid || state.uid || null,
      generation: state.generation,
      user
    });
  }

  function isAuthCurrent(context) {
    const expected = context?.auth;
    if (!expected?.uid || !expected.user) return false;
    return window.auth?.currentUser === expected.user
      && window.auth?.currentUser?.uid === expected.uid
      && window.App.authState?.generation === expected.generation;
  }

  function activeCount() {
    let count = actions.size;
    runs.forEach(context => {
      if (EXECUTING.has(context.status)) count += 1;
    });
    return count;
  }

  function isFull() {
    let count = actions.size;
    runs.forEach(context => {
      if (EXECUTING.has(context.status) && !context.config?.planDevice) count += 1;
    });
    return count >= MAX_ACTIVE_RUNS;
  }

  function intend() { return ++intents; }
  const awaited = () => decided !== intents;
  // The view shows what was chosen, so what was asked for before it is late.
  function decide() { decided = intend(); settleChoice(); }
  // Resolves once no choice is on its way: what comes by itself waits for it,
  // as a choice that comes to nothing leaves the chat before it standing.
  let choiceWaiters = [];
  function settleChoice() { choiceWaiters.splice(0).forEach(resolve => resolve()); }
  async function whenDecided() {
    while (awaited()) await new Promise(resolve => choiceWaiters.push(resolve));
  }
  // Chosen is what is on screen already: a choice still on its way is dropped.
  // A chat that loads already is such a choice no more: it goes on.
  function stay() {
    if (!seeking()) return;
    decide();
    settleOpening("");
    emit("opening-failed", null);
  }
  // A choice is on its way that the page does not show yet (a computer is
  // asked first): neither what is on screen nor what loads is what is wanted.
  const seeking = () => awaited() && !(openingBookmarkId && openingAt === intents);

  // Every choice that takes time is made in here, so that none stays open:
  // whatever becomes of `work` (nothing, a refusal, an exception), a choice
  // that did not reach the screen gives back the view before it. `wanted()`
  // is asked after every wait: false once something else was chosen.
  // `unasked`: nobody chose, so any choice comes first.
  async function choose(bookmarkId, work, { unasked = false } = {}) {
    if (unasked && (awaited() || (openingBookmarkId && openingBookmarkId !== cleanId(bookmarkId)))) return undefined;
    const mine = unasked ? intents : intend();
    const wanted = () => mine === intents;
    let shown;
    try {
      shown = await work(wanted);
      return shown;
    } finally {
      if (wanted() && (awaited() || (shown !== true && openingBookmarkId))) failOpening();
    }
  }

  function beginOpening(bookmarkId) {
    openingAt = intents;
    // Announced before the first paint already (chat-address.js): who waits
    // for it goes on waiting.
    if (openingBookmarkId && openingBookmarkId === cleanId(bookmarkId)) return;
    settleOpening("");
    openingBookmarkId = cleanId(bookmarkId);
    if (openingBookmarkId) emit("opening", null);
  }

  // Whatever the view shows next ends the wait: the chosen chat, or another.
  function settleOpening(shownBookmarkId) {
    if (!openingBookmarkId) return;
    const shown = openingBookmarkId === shownBookmarkId;
    openingBookmarkId = "";
    openingWaiters.splice(0).forEach(resolve => resolve(shown));
  }

  // The choice came to nothing: the view before it stays.
  function failOpening() {
    if (!awaited() && !openingBookmarkId) return;
    decided = intents;
    settleChoice();
    settleOpening("");
    emit("opening-failed", null);
  }

  // Resolves once the view is decided: true when the chosen chat is on screen
  // (at once when none is loading), false when it is not coming.
  function whenOpened() {
    if (!openingBookmarkId) return Promise.resolve(true);
    return new Promise(resolve => openingWaiters.push(resolve));
  }

  // The chat this run belongs to is the one the page shows. isVisible alone is
  // also true for the chat hidden behind one that loads.
  function onScreen(runId) {
    return !openingBookmarkId && isVisible(runId);
  }

  function emit(type, context = null) {
    const detail = {
      type,
      runId: context?.runId || null,
      visibleRunId,
      activeCount: activeCount(),
      maxActiveRuns: MAX_ACTIVE_RUNS,
      context
    };
    window.dispatchEvent(new CustomEvent("consensio:run-registry-change", { detail }));
  }

  // Several changes made together (a run created and started in one click)
  // are projected once, at the end: each projection reads the layout its
  // predecessor just wrote, and two of them in the click on Send held the
  // first frame back. Events are still sent per change.
  let batchDepth = 0;
  let batchedRender = false;
  function batch(changes) {
    batchDepth += 1;
    try {
      return changes();
    } finally {
      batchDepth -= 1;
      if (!batchDepth && batchedRender) {
        batchedRender = false;
        renderVisible();
      }
    }
  }

  function renderVisible() {
    if (batchDepth) { batchedRender = true; return; }
    if (typeof projector !== "function") return;
    projector(visibleRunId ? runs.get(visibleRunId) || null : null, {
      visibleRunId,
      selectedConversationBasis,
      savedView: visibleSavedView
    });
  }

  function releaseConversationLock(context) {
    const key = context?.conversationLockKey;
    if (key && conversationLocks.get(key) === context.runId) {
      conversationLocks.delete(key);
    }
  }

  function create(spec = {}) {
    if (!spec.config?.planDevice && isFull()) {
      throw new RunRegistryError(
        "parallel_limit",
        "Two answers are already running. Wait for one to finish or stop it first."
      );
    }

    const basis = normalizeBasis(spec.basis);
    if (basis?.bookmarkId && blockedBookmarkIds.has(basis.bookmarkId)) {
      throw new RunRegistryError(
        "bookmark_deleting",
        "This chat is being deleted. Wait for that to finish before you continue it."
      );
    }
    const conversationLockKey = spec.followup === true ? basis?.key || "" : "";
    if (conversationLockKey) {
      const ownerRunId = conversationLocks.get(conversationLockKey);
      const owner = ownerRunId ? runs.get(ownerRunId) : null;
      if (owner && EXECUTING.has(owner.status)) {
        throw new RunRegistryError(
          "conversation_busy",
          "A follow-up for this conversation is already running. Wait for it to finish or cancel it first."
        );
      }
      if (owner?.keepConversationLock) {
        throw new RunRegistryError(
          "conversation_uncertain",
          "It isn’t clear yet how your previous message ended. Close consens.io and open this chat again before you go on."
        );
      }
      if (ownerRunId) conversationLocks.delete(conversationLockKey);
    }

    const runId = cleanId(spec.runId) || randomId();
    // `startedAt`: a run picked up again began before this page did. A clock
    // that is ahead of this device's would count backwards.
    const startedAt = Math.min(Date.now(), Number(spec.startedAt) || Infinity);
    const config = deepFreeze(cloneValue(spec.config || {}));
    const context = {
      runId,
      requestIdentity: cleanId(spec.requestIdentity) || runId,
      status: "starting",
      phase: "prepare",
      createdAt: startedAt,
      startedAt,
      updatedAt: startedAt,
      finishedAt: null,
      auth: spec.auth || authSnapshot(),
      question: String(spec.question || ""),
      mode: String(spec.mode || "Standard"),
      config,
      basis,
      conversationLockKey,
      bookmark: {
        id: cleanId(spec.bookmarkId),
        title: String(spec.bookmarkTitle || spec.question || ""),
        status: "pending",
        writes: 0,
        latestMeta: cloneValue(basis?.bookmarkMeta || null),
        uiReady: false,
        error: null
      },
      usage: cloneValue(spec.usage || null),
      attachments: cloneAttachments(spec.attachments || []),
      attachmentMeta: cloneAttachments(spec.attachmentMeta || []),
      evidenceSources: [],
      modelResults: Object.create(null),
      consensus: {
        status: "idle",
        streamText: "",
        text: "",
        differences: "",
        differencesData: null,
        sources: [],
        resultId: null,
        citationMeta: null,
        modelLabels: Object.create(null),
        completedTurn: null,
        bookmarkPayload: null,
        error: null
      },
      progress: {
        totalModels: 0,
        completedModels: 0,
        successfulModels: 0,
        failedModels: 0
      },
      persistence: {
        pendingWrites: 0,
        modelWrites: 0,
        consensusWrite: false,
        consensusPromise: null,
        consensusBookmark: null,
        consensusVersionParts: null,
        status: "pending",
        errors: []
      },
      controllers: {
        query: null,
        providers: new Map(),
        consensus: null
      },
      // A follow-up passes its complete history, the continued turn included,
      // so the run's first projection already shows that turn in the
      // history: a view without it was briefly shorter than the page and
      // snapped the reader to the top.
      historyTurns: cloneValue(Array.isArray(spec.historyTurns) ? spec.historyTurns : basis?.historyTurns || []),
      previousExchange: basis && basis.question && basis.consensus
        ? {
            question: basis.question,
            consensus: basis.consensus,
            turn: cloneValue(basis.currentTurn)
          }
        : null,
      completedBasis: null,
      error: null,
      cancelHook: null,
      keepConversationLock: false,
      metadata: cloneValue(spec.metadata || {})
    };

    runs.set(runId, context);
    if (conversationLockKey) conversationLocks.set(conversationLockKey, runId);
    // `background`: a run picked up again after a reload, while the reader is
    // in another chat (agent-chat.js resume). `unasked`: it takes the view,
    // but by itself, so a choice still on its way goes on.
    if (!spec.background) {
      if (!spec.unasked) decide();
      settleOpening(context.bookmark.id);
      visibleRunId = runId;
      visibleSavedView = null;
      selectedConversationBasis = null;
    }
    emit("created", context);
    renderVisible();
    return context;
  }

  function get(runId) {
    return runs.get(cleanId(runId)) || null;
  }

  function update(runId, mutator, { render = true, eventType = "updated" } = {}) {
    const context = get(runId);
    if (!context) return null;
    if (typeof mutator === "function") mutator(context);
    else if (mutator && typeof mutator === "object") Object.assign(context, mutator);
    context.updatedAt = Date.now();
    emit(eventType, context);
    if (render && visibleRunId === context.runId) renderVisible();
    return context;
  }

  function setStatus(runId, status, error = null) {
    if (![...EXECUTING, ...TERMINAL].includes(status)) return get(runId);
    const current = get(runId);
    // Terminal means terminal. A late callback must not resurrect a canceled
    // or failed context by setting it back to running/succeeded.
    if (!current || TERMINAL.has(current.status)) return current;
    return update(runId, context => {
      context.status = status;
      if (status === "running" && !context.startedAt) context.startedAt = Date.now();
      if (TERMINAL.has(status)) {
        context.finishedAt = Date.now();
        if (error) context.error = error;
        // A canceled/failed follow-up whose pending server turn has an
        // unknown disposition must keep the local chat fence. Starting a
        // sibling turn behind an uncertain predecessor would make ordering
        // ambiguous. Session teardown still clears every fence.
        if (!context.keepConversationLock) releaseConversationLock(context);
      }
    }, { eventType: TERMINAL.has(status) ? "finished" : "updated" });
  }

  function setPhase(runId, phase) {
    return update(runId, context => { context.phase = String(phase || context.phase); });
  }

  function isExecuting(runId) {
    return EXECUTING.has(get(runId)?.status);
  }

  function isVisible(runId) {
    return cleanId(runId) === visibleRunId;
  }

  function visible() {
    return visibleRunId ? get(visibleRunId) : null;
  }

  function basisFromContext(context) {
    if (context?.config.executionMode === "agent" && ["failed", "canceled"].includes(context.status)) {
      // A stopped message stays in its chat (agent-chat.js keepStoppedChat).
      return normalizeBasis(context.completedBasis || context.basis);
    }
    if (!context || context.status !== "succeeded") return null;
    return normalizeBasis(context.completedBasis);
  }

  function show(runId, { selectConversation = true, unasked = false } = {}) {
    const context = get(runId);
    if (!context) return false;
    if (!unasked) decide();
    settleOpening(context.bookmark.id);
    visibleRunId = context.runId;
    visibleSavedView = null;
    if (selectConversation) selectedConversationBasis = basisFromContext(context);
    emit("visible", context);
    renderVisible();
    return true;
  }

  function showSavedView(view, basis = null, { unasked = false } = {}) {
    if (!unasked) decide();
    settleOpening(cleanId(view?.bookmarkId));
    visibleRunId = null;
    visibleSavedView = cloneValue(view || null);
    selectedConversationBasis = normalizeBasis(basis);
    emit("saved-view", null);
    renderVisible();
  }

  // `unasked`: the chat on screen is gone, a choice on its way goes on, and
  // so does the chat that loads for it.
  function clearVisible({ keepConversationBasis = false, unasked = false } = {}) {
    if (!unasked) {
      decide();
      settleOpening("");
      // A refused message carried into a new chat is a separate send,
      // even when the person clicks again within the double-click interval.
      if (!keepConversationBasis) lastStart = { at: 0, message: "" };
    }
    visibleRunId = null;
    visibleSavedView = null;
    if (!keepConversationBasis) selectedConversationBasis = null;
    emit("visible-cleared", null);
    renderVisible();
  }

  function selectConversationBasis(basis) {
    selectedConversationBasis = normalizeBasis(basis);
    emit("conversation-selected", visible());
    return selectedConversationBasis;
  }

  // A chat renamed while it is open (firebase.js applyBookmarkTitle): every
  // run of it carries the new name, a running follow-up too (its sidebar
  // row reads it, and when it ends it hands its name to the next basis),
  // and so do the bases a next message starts from. A run that kept the
  // old name brought it back during and after a follow-up.
  function retitle(bookmarkId, title, { source = "" } = {}) {
    const id = cleanId(bookmarkId);
    const name = String(title || "");
    if (!id || !name) return;
    const apply = basis => {
      if (basis?.bookmarkId !== id) return;
      basis.title = name;
      if (basis.bookmarkMeta) basis.bookmarkMeta.title = name;
    };
    apply(selectedConversationBasis);
    runs.forEach(context => {
      apply(context.completedBasis);
      apply(context.basis);
      if (context.bookmark?.id !== id) return;
      update(context.runId, run => {
        run.bookmark.title = name;
        if (run.bookmark.latestMeta) {
          run.bookmark.latestMeta.title = name;
          if (source) run.bookmark.latestMeta.title_source = source;
        }
      }, { render: false });
    });
  }

  function getSelectedConversationBasis({ includeHistory = true } = {}) {
    return cloneValue(selectedConversationBasis && !includeHistory
      ? { ...selectedConversationBasis, historyTurns: [] } : selectedConversationBasis);
  }

  function getSelectedConversationIdentity() {
    if (!selectedConversationBasis) return null;
    // Only scalars. The input gate and scroll handlers run while reading
    // large answers and must never copy the transcript or its work log.
    const { bookmarkId, executionMode, chatId, turnId, continuationUnavailable, temporary, currentTurn, historyTurns } = selectedConversationBasis;
    return { bookmarkId, executionMode, chatId, turnId, continuationUnavailable, temporary,
      // Whether anything was answered, and the chat its messages were carried from last (chat-handoff.js).
      said: Boolean(currentTurn?.consensus || historyTurns.length),
      origin: (currentTurn?.carried || historyTurns.findLast(turn => turn?.carried)?.carried)?.chat || "",
      googleData: Boolean(currentTurn?.agent_settings?.google_data) };
  }

  function pruneSavedAgentRuns() {
    const bookmarks = new Set();
    let kept = 0;
    // Saved chats can be reloaded from bookmarks. Keeping every completed
    // follow-up would retain a separate copy of its entire history forever.
    for (const context of Array.from(runs.values()).reverse()) {
      if (context.config.executionMode !== "agent" || context.status !== "succeeded"
        || context.bookmark.status !== "succeeded" || !context.completedBasis) continue;
      const protectedRun = context.runId === visibleRunId || context.runId === selectedConversationBasis?.runId
        || context.keepConversationLock || Array.from(actions.values()).some(action => action.ownerRunId === context.runId);
      if (!protectedRun && (bookmarks.has(context.bookmark.id) || kept >= MAX_SAVED_AGENT_RUNS)) {
        runs.delete(context.runId);
        continue;
      }
      bookmarks.add(context.bookmark.id);
      kept++;
    }
  }

  // The conversation goes on in another chat (chat-handoff.js): the run is
  // that chat's from here on, and the one it came from is free again. Without
  // a chat id it is the first message of a new one.
  function move(runId, value) {
    return update(runId, context => {
      const basis = normalizeBasis(value);
      releaseConversationLock(context);
      context.basis = basis.chatId ? basis : null;
      context.conversationLockKey = basis.chatId ? basis.key : "";
      if (basis.chatId) {
        context.metadata.chatId = basis.chatId;
        conversationLocks.set(basis.key, context.runId);
      } else context.historyTurns = [];
      Object.assign(context.bookmark, { id: basis.bookmarkId, title: basis.title, latestMeta: cloneValue(basis.bookmarkMeta), uiReady: false });
    });
  }

  // A run picked up after a reload beside another chat knows none of its
  // chat's earlier turns (agent-chat.js resume). Its saved chat has just been
  // opened: that is what the run goes on from, without the run's own message,
  // which the chat can have already while the reviewers work.
  function goOnFromSaved(runId) {
    const context = get(runId), saved = selectedConversationBasis;
    if (!context || visibleRunId || !saved?.chatId || saved.chatId !== cleanId(context.metadata.chatId)) return false;
    const turns = [...saved.historyTurns, saved.currentTurn]
      .filter(turn => turn && turn.client_request_id !== context.requestIdentity);
    const last = turns.at(-1);
    context.basis = last && last !== saved.currentTurn
      ? normalizeBasis({ ...saved, currentTurn: last, historyTurns: turns.slice(0, -1), turnId: last.turn_id || last.id,
        question: last.question, consensus: last.consensus }) : saved;
    context.historyTurns = cloneValue(turns);
    delete context.metadata.historyMissing;
    if (!conversationLocks.has(saved.key)) {
      context.conversationLockKey = saved.key;
      conversationLocks.set(saved.key, context.runId);
    }
    return true;
  }

  function setCompletedBasis(runId, basis) {
    const normalized = normalizeBasis(basis);
    return update(runId, context => {
      context.completedBasis = normalized;
      if (visibleRunId === context.runId) selectedConversationBasis = normalized;
      pruneSavedAgentRuns();
    });
  }

  function cancel(runId, reason = "user") {
    const context = get(runId);
    if (!context || !EXECUTING.has(context.status)) return false;
    context.controllers.query?.abort?.();
    context.controllers.providers?.forEach?.(controller => controller?.abort?.());
    context.controllers.consensus?.abort?.();
    try { context.cancelHook?.(reason, context); } catch (error) {
      console.error("Run cancellation cleanup failed:", error);
    }
    context.phase = "canceled";
    setStatus(context.runId, "canceled", { code: "canceled", reason });
    return true;
  }

  // Costly post-actions such as an Agent answer's recovery (agent-chat.js)
  // share the same two-slot admission and
  // browser-session cancellation boundary. They do not replace the immutable
  // result context they annotate, but the registry still owns their controller.
  function beginAction(spec = {}) {
    const key = cleanId(spec.key);
    const ownerRunId = cleanId(spec.ownerRunId);
    const bookmarkId = cleanId(spec.bookmarkId);
    // A bookmark is the mutation resource. Two visible run contexts may point
    // at the same bookmark, so post-actions must deduplicate on the bookmark
    // before falling back to their owning run.
    const ownerKey = bookmarkId ? `bookmark:${bookmarkId}` : (ownerRunId || "session");
    const identity = `${ownerKey}:${key}`;
    if (!key) throw new RunRegistryError("invalid_action", "This action could not be started.");
    if (bookmarkId && blockedBookmarkIds.has(bookmarkId)) {
      throw new RunRegistryError("bookmark_deleting", "This chat is being deleted.");
    }
    if (Array.from(actions.values()).some(action => action.identity === identity)) {
      throw new RunRegistryError("action_busy", "This action is already running.");
    }
    if (isFull()) {
      throw new RunRegistryError(
        "parallel_limit",
        "Two AI runs are already active. Wait for one to finish or cancel it first."
      );
    }
    const actionId = cleanId(spec.actionId) || `action_${randomId().slice(4)}`;
    const action = {
      actionId,
      identity,
      key,
      ownerRunId,
      bookmarkId,
      auth: spec.auth || authSnapshot(),
      controller: spec.controller || new AbortController(),
      startedAt: Date.now()
    };
    actions.set(actionId, action);
    emit("action-started", ownerRunId ? get(ownerRunId) : null);
    return action;
  }

  function finishAction(actionId) {
    const id = cleanId(actionId);
    const action = actions.get(id);
    if (!action) return false;
    actions.delete(id);
    emit("action-finished", action.ownerRunId ? get(action.ownerRunId) : null);
    return true;
  }

  function cancelActionsForBookmark(bookmarkId, reason = "bookmark_deleted") {
    const id = cleanId(bookmarkId);
    Array.from(actions.values()).forEach(action => {
      if (action.bookmarkId !== id) return;
      try { action.controller?.abort?.(reason); } catch (_) { action.controller?.abort?.(); }
      actions.delete(action.actionId);
    });
    emit("actions-canceled", null);
  }

  function blockBookmarkMutation(bookmarkId) {
    const id = cleanId(bookmarkId);
    if (!id) return false;
    blockedBookmarkIds.add(id);
    emit("bookmark-blocked", null);
    return true;
  }

  const isBlocked = bookmarkId => blockedBookmarkIds.has(cleanId(bookmarkId));

  function unblockBookmarkMutation(bookmarkId) {
    const removed = blockedBookmarkIds.delete(cleanId(bookmarkId));
    if (removed) emit("bookmark-unblocked", null);
    return removed;
  }

  function cancelAll(reason = "session_end") {
    Array.from(actions.values()).forEach(action => {
      try { action.controller?.abort?.(reason); } catch (_) { action.controller?.abort?.(); }
    });
    actions.clear();
    Array.from(runs.values()).forEach(context => {
      if (EXECUTING.has(context.status)) cancel(context.runId, reason);
    });
  }

  function clearAll(reason = "session_end") {
    cancelAll(reason);
    runs.clear();
    conversationLocks.clear();
    blockedBookmarkIds.clear();
    decide();
    settleOpening("");
    visibleRunId = null;
    selectedConversationBasis = null;
    visibleSavedView = null;
    emit("cleared", null);
    renderVisible();
  }

  // The run that shows this chat as it is now, or null where only its saved
  // copy does. A follow-up that failed or was stopped knows just itself and
  // never stands for the chat. Did it reach the server, it is a turn there,
  // and the answer before it is no longer the chat's last either. A stopped
  // first message is the whole chat, and its saved copy names it as running
  // until the server has closed its turn.
  function findByBookmarkId(bookmarkId) {
    const id = cleanId(bookmarkId);
    if (!id) return null;
    const matches = Array.from(runs.values()).reverse()
      .filter(context => context.bookmark.id === id && context.bookmark.deleted !== true)
      .sort((left, right) => right.createdAt - left.createdAt);
    const executing = matches.find(context => EXECUTING.has(context.status));
    if (executing) return executing;
    const last = matches.find(context => context.status === "succeeded" || context.metadata?.requestSent);
    // Nor does a follow-up resumed after a reload (agent-chat.js resume) once
    // saved: it knows none of its chat's earlier turns.
    const whole = last?.status === "succeeded" || (last?.status === "canceled" && !last.basis && last === matches[matches.length - 1]);
    return whole && !last.metadata?.historyMissing && !last.metadata?.outrun ? last : null;
  }

  // The chat went on without this page (another device, connect-outbox.js), so
  // no run of it here shows it as it is now. `request`, `turn`: whose answer
  // that was; one of this page's own changes nothing. Without a chat: the page
  // was away and cannot tell which. A specific receipt invalidates even the
  // visible snapshot: the reader may leave before its refresh completes.
  function outrun(bookmarkId, { request = "", turn = "" } = {}) {
    const id = cleanId(bookmarkId);
    if (id && !request && !turn) return;
    const there = Array.from(runs.values()).filter(context => !id || context.bookmark.id === id);
    const answer = context => context.consensus?.completedTurn?.turn_id || context.consensus?.completedTurn?.id;
    if (there.some(context => (request && context.requestIdentity === request) || (turn && answer(context) === turn))) return;
    there.forEach(context => {
      if (!EXECUTING.has(context.status) && (id || context.runId !== visibleRunId)) context.metadata.outrun = true;
    });
  }

  function list() {
    return Array.from(runs.values()).sort((left, right) => left.createdAt - right.createdAt);
  }

  function notePersistence(runId, patch = {}) {
    return update(runId, context => {
      Object.assign(context.persistence, patch);
      if (patch.error) context.persistence.errors.push(patch.error);
    }, { render: false, eventType: "persistence" });
  }

  // The second click of a double click finds the field emptied, or filled
  // again by a send that failed at once: neither is a message of its own.
  // Other words within that time are, as an answer can be there that fast.
  function claimStartAction(message = "") {
    const now = Date.now();
    if (now - lastStart.at < 450 && (!message || message === lastStart.message)) return false;
    lastStart = { at: now, message };
    return true;
  }

  function setProjector(nextProjector) {
    projector = typeof nextProjector === "function" ? nextProjector : null;
    renderVisible();
  }

  function snapshot() {
    return Object.freeze({
      visibleRunId,
      activeCount: activeCount(),
      maxActiveRuns: MAX_ACTIVE_RUNS,
      selectedConversationBasis: cloneValue(selectedConversationBasis),
      actions: Array.from(actions.values()).map(action => ({
        actionId: action.actionId,
        key: action.key,
        ownerRunId: action.ownerRunId,
        bookmarkId: action.bookmarkId,
        startedAt: action.startedAt
      })),
      runs: Array.from(runs.values()).map(context => ({
        runId: context.runId,
        status: context.status,
        phase: context.phase,
        question: context.question,
        bookmarkId: context.bookmark.id,
        createdAt: context.createdAt,
        finishedAt: context.finishedAt
      }))
    });
  }

  window.App.runRegistry = Object.freeze({
    MAX_ACTIVE_RUNS,
    RunRegistryError,
    create,
    get,
    update,
    setStatus,
    setPhase,
    isExecuting,
    isVisible,
    onScreen,
    intent: () => intents,
    goOnFromSaved,
    choose,
    awaited,
    whenDecided,
    seeking,
    stay,
    opening: () => openingBookmarkId,
    beginOpening,
    failOpening,
    whenOpened,
    isAuthCurrent,
    visible,
    show,
    showSavedView,
    clearVisible,
    selectConversationBasis,
    getSelectedConversationBasis,
    getSelectedConversationIdentity,
    retitle,
    setCompletedBasis,
    move,
    cancel,
    beginAction,
    finishAction,
    cancelActionsForBookmark,
    blockBookmarkMutation,
    unblockBookmarkMutation,
    isBlocked,
    cancelAll,
    clearAll,
    activeCount,
    list,
    findByBookmarkId,
    outrun,
    notePersistence,
    claimStartAction,
    setProjector,
    renderVisible,
    batch,
    snapshot
  });
})();
