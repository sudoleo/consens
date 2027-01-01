// =====================================================================
// side-chat.js
// A question on the side: a small chat beside the chat on screen. It knows
// everything written there, also while that chat's agent still works, and
// that chat never sees it. The server keeps it as a temporary chat of its
// own, one per chat (app/services/chat_branches.py), and deletes it with the
// chat or a day after its last message. Beside a chat of the user's own plan
// it lives on their computer, under the same plan (connect.js sends it there,
// connect/beside.mjs answers).
//
// It opens only on a click: the glyph at the top right of a chat, "Ask on
// the side" on selected text, or the answer's "…" in the iPhone app. Wide
// screens dock it at the right in its own lane (body.side-chat-docked, side-chat.css),
// where the room is short it floats over the chat, a phone shows it as a
// sheet. Closing it only hides it: a running answer goes on.
//
// Its messages do not pass the run registry: the registry's runs are the
// chats of the sidebar, with rows, notices, drafts and the main field's
// Stop. This file follows its own runs with the same parts (streamSSERequest,
// App.agentLive) and draws a finished answer as the history does
// (App.followup.buildHistoryTurn).
//
// App.sideChat: open({ quote, trigger }), close(), isOpen(), available()
// (a chat it can stand beside is on screen), sync(), model() (the pick may be another).
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const DOCK_QUERY = "(min-width: 1100px)";
  const PHONE_QUERY = "(max-width: 640px)";
  // The width of its lane (side-chat.css), and what the chat keeps beside it.
  const WIDTH = 420;
  const MIN_CHAT = 560;
  // What an answer taken over into the chat may hold: a question has 8,000.
  const TAKE_CHARS = 5000;
  // A stop the server has not confirmed by then frees the field anyway.
  const STOP_WAIT_MS = 8000;
  // One of these ended the stream, not the answer (agent-chat.js follow).
  const RESUMABLE = new Set(["request_failed", "stream_read_failed", "stream_incomplete"]);
  const svg = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    fresh: svg('<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"></path><path d="M17.4 3.6a1.8 1.8 0 0 1 2.6 2.6L11.6 14.6 8 16l1.4-3.6Z"></path>'),
    keep: svg('<path d="M14 4h6v6"></path><path d="M20 4l-8 8"></path><path d="M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"></path>'),
    take: svg('<path d="M9 7 4 12l5 5"></path><path d="M4 12h11a5 5 0 0 1 5 5v1"></path>'),
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="send-arrow" d="M12 19V5M6 11l6-6 6 6"></path><rect class="send-stop" x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"></rect></svg>',
  };
  const t = (text, params) => App.t?.(text, params) ?? text;
  const matches = query => Boolean(window.matchMedia?.(query)?.matches);
  const registry = () => App.runRegistry || null;
  const uid = () => window.auth?.currentUser?.uid || "";

  // One per chat it was opened beside, for as long as the page lives:
  // { mainId, id, entries, loaded, loading, failed, draft, quote, fresh, news }.
  const chats = new Map();
  let owner = "";
  let ui = null;
  // The chat whose side chat is on screen.
  let view = null;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  const beside = () => App.sideButton.beside();
  const deviceOf = state => App.connect?.chat?.(state.mainId)?.device || "";

  function stateOf(mainId) {
    let state = chats.get(mainId);
    if (!state) {
      state = { mainId, id: "", entries: [], loaded: false, loading: null, failed: false, draft: "", quote: "", fresh: false, news: false };
      chats.set(mainId, state);
    }
    return state;
  }
  const current = state => chats.get(state.mainId) === state && uid() === owner;
  const running = state => state?.entries.find(entry => entry.state === "running" || entry.state === "stopping") || null;

  // ---- The server ---------------------------------------------------------------
  async function headers() {
    const user = window.auth?.currentUser;
    if (!user || user.uid !== owner) throw new DOMException("Account changed", "AbortError");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }
  async function api(path, { method = "GET", body, signal } = {}) {
    return App.withRequestDeadline(async requestSignal => {
      const request = [path, { method, signal: requestSignal,
        headers: { ...(await headers()), ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) }];
      const response = await (App.connect?.fetch?.(...request) ?? fetch(...request));
      const data = await App.readJson(response);
      if (!response.ok) throw App.httpError(response, data);
      return data;
    }, { signal });
  }
  function setId(state, id) {
    state.uncertain = false;
    state.id = id;
    if (id && deviceOf(state)) App.connect.aside(state.mainId, id);
  }
  const sidePath = state => `/agent/chats/${encodeURIComponent(state.mainId)}/side`;

  function load(state) {
    if (state.loaded || state.loading) return state.loading;
    state.failed = false;
    state.loading = api(sidePath(state)).then(({ side }) => {
      if (!current(state)) return;
      setId(state, side?.chat_id || "");
      state.entries = (side?.turns || []).map(turn => ({ turn, question: turn.question, requestId: turn.client_request_id || "",
        state: turn.status === "pending" && turn.client_request_id ? "running" : "done", events: turn.agent_activity || [], text: "",
        startedAt: Date.parse(turn.created_at) || Date.now() }));
      state.loaded = true;
      // Asked before a reload, still being answered.
      for (const entry of state.entries) {
        if (entry.state !== "running") continue;
        // Recovery must repeat the original selection, even an empty
        // comparison set: the server checks the request identity.
        const saved = entry.turn.agent_settings || {};
        entry.turn = null;
        run(state, entry, { chat_id: state.id, question: entry.question, client_request_id: entry.requestId,
          bookmark_id: bookmarkId(), model_id: saved.selection?.model_id ?? null,
          reasoning_effort: saved.selection?.reasoning_effort || "default", comparison_models: saved.comparison_selection ?? null,
          google_data_consent: saved.google_data_consent === true }, { post: false });
      }
    }).catch(error => {
      if (error?.name !== "AbortError") state.failed = true;
    }).finally(() => {
      state.loading = null;
      if (view === state) draw();
    });
    return state.loading;
  }

  // ---- One message ----------------------------------------------------------------
  const hex = () => crypto.randomUUID().replaceAll("-", "");
  const bookmarkId = () => `b_side_${hex()}`;

  // The next message's model as the field of the chat has it; a pick from
  // the other side (the user's own plan beside a chat at consens, or the
  // other way round) cannot answer here, the chat's own model does.
  function settings() {
    const pick = App.agentChat?.pick?.() || {};
    const device = beside()?.device;
    if (device) {
      if (pick.device_id === device) return pick;
    } else if (pick.model_id && !pick.device_id && !String(pick.model_id).startsWith("plan:")) return pick;
    const own = registry()?.getSelectedConversationBasis?.({ includeHistory: false })?.currentTurn?.agent_settings;
    return beside()?.settings || own || pick;
  }
  function reviewers() {
    return Object.fromEntries((App.modelPrefs || []).filter(pref => document.getElementById(pref.checkId)?.checked)
      .map(pref => [pref.provider, document.getElementById(pref.selectId)?.value]));
  }
  function zone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (_) { return null; /* the server's day */ }
  }
  function requestBody(state, entry) {
    const { model_id: model, reasoning_effort: effort } = settings();
    // The answer comes from the user's plan: nobody at consens reads or checks it.
    if (deviceOf(state)) {
      return { chat_id: state.id, question: entry.question, client_request_id: entry.requestId, recover_only: false,
        model_id: model ?? null, reasoning_effort: effort || "default", timezone: zone() };
    }
    const models = reviewers();
    const checks = Object.keys(models).length ? App.words?.reviewerSetting?.() || "always" : "off";
    const instructions = checks !== "off" && App.userSettings?.get?.("reviewer_instructions");
    return { chat_id: state.id, question: entry.question, client_request_id: entry.requestId, bookmark_id: bookmarkId(),
      recover_only: false, model_id: model ?? null, reasoning_effort: effort || "default", comparison_models: models,
      file_ids: [], google_selection: null, google_data_consent: App.agentGoogle?.consent?.() === true, timezone: zone(),
      reviewers: checks, ...(App.userSettings?.get?.("findings_to_agent") !== false ? { findings_to_agent: true } : {}),
      ...(instructions ? { reviewer_instructions: instructions } : {}) };
  }

  // A reload can see an empty side chat while its first POST /agent is
  // still on its way. The same confirmation must have the same identity,
  // without keeping even a draft of this temporary chat on the device.
  async function firstRequest(id, question) {
    const bytes = new TextEncoder().encode(JSON.stringify([id, question]));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  const changedChat = () => new Error(t("This chat has changed. Open it again before you ask."));

  async function create(state, signal) {
    // Older computers ignore "replaces". After a lost reply look first,
    // before another fresh POST could discard the new chat.
    if (state.uncertain) {
      const { side } = await api(sidePath(state), { signal });
      if (!current(state) || signal?.aborted) throw new DOMException("Stopped", "AbortError");
      if (side?.chat_id && side.chat_id !== state.id) {
        // Another tab may already have replaced our replacement.
        if (state.fresh && state.id && side.replaces !== state.id) throw changedChat();
        return side;
      }
    }
    const replaces = App.connect?.chat?.(state.id)?.chat || state.id;
    const body = state.fresh && replaces ? { fresh: true, replaces } : {};
    state.uncertain = true;
    const opened = await api(sidePath(state), { method: "POST", body, signal });
    if (!opened?.chat_id) throw new Error("Missing side chat");
    return opened;
  }

  async function ask(state, question, retry) {
    const again = retry && !retry.stopped && !retry.spent;
    const first = retry ? retry.first && again : !state.entries.length;
    const requestId = again ? retry.requestId : hex();
    const entry = { question, first, requestId, state: "running", events: [], text: "", turn: null, startedAt: Date.now() };
    state.entries.push(entry);
    draw();
    reveal(entry);
    App.trackAppEvent?.("app_side_chat_asked", { first: state.entries.length === 1 });
    entry.controller = new AbortController();
    const { signal } = entry.controller;
    // A different chat can be on screen by the time creation returns.
    const body = requestBody(state, entry);
    if (deviceOf(state)) body.sign_in = App.connect.signIn?.(deviceOf(state));
    const over = () => signal.aborted || !current(state) || entry.stopped;
    const start = async () => {
      if (state.reset) await state.reset;
      if (over() || (state.id && !state.fresh)) return;
      const { chat_id: id } = await create(state, signal);
      if (over()) return;
      setId(state, id);
      state.fresh = false;
    };
    const send = async () => {
      // It reads what stands in the chat beside it: where that one takes only
      // signed messages, this browser needs the same approval.
      const device = deviceOf(state);
      if (!over() && device && App.connect.signs(state.mainId) && !(await App.connectAccess?.ready(device))) {
        throw new DOMException("Not allowed on the computer", "AbortError");
      }
      if (over()) return;
      if (entry.first) entry.requestId = await firstRequest(state.id, entry.question);
      if (over()) return;
      return run(state, entry, { ...body, chat_id: state.id, client_request_id: entry.requestId }, { throws: true });
    };
    try {
      await start();
      try {
        await send();
      } catch (error) {
        // Gone a day after its last message, with this page still open.
        if (error.status !== 404 || entry.accepted || entry.stopped || !current(state)) throw error;
        // A 404 can also mean another tab replaced the chat. Only the
        // creator can safely retry without seeing the new conversation.
        const opened = await api(sidePath(state), { method: "POST", body: {}, signal });
        if (over()) return;
        if (!opened?.chat_id || opened.created !== true) throw changedChat();
        setId(state, opened.chat_id);
        entry.first = true;
        if (state.entries.length > 1) {
          for (const previous of state.entries) if (previous !== entry) release(previous);
          state.entries = [entry];
          if (state === view) {
            draw();
            App.toast?.({ message: t("The side chat expired. Your question starts a new one.") });
          }
        }
        await send();
      }
    } catch (error) { fail(state, entry, error); }
  }

  // Follows one message to its end, by its stream or, where that breaks, by
  // asking the server (agent-live.js). The answer is taken as done when the
  // server hands the chat over; the reviewers' notes land on it later.
  async function run(state, entry, body, { post = true, throws = false } = {}) {
    entry.modelId = body.model_id;
    entry.controller ||= new AbortController();
    const { signal } = entry.controller;
    const seen = App.agentLive.sequence();
    const lives = () => entry.state === "running" && !signal.aborted;
    const handlers = {
      accepted() { entry.accepted = true; },
      started() { entry.accepted = true; },
      quota(event) { if (current(state)) App.agentChat?.receiveBudget?.(event.token_budget, owner); },
      activity(event) {
        if (!lives()) return;
        App.agentActivity?.receive(entry.events, event);
        if (event.kind === "status" && event.clear_response) entry.text = "";
        if (event.settings) entry.settings = event.settings;
        paint(entry);
      },
      reset(event) { if (lives()) { entry.text = String(event.text || ""); paint(entry); } },
      delta(event) { if (lives() && event.text) { entry.text += event.text; paint(entry, true); } },
      review(event) {
        entry.review = event.review;
        if (entry.state === "done" && entry.turn) reviewed(entry, { ...entry.turn, agent_review: event.review }, false);
      },
      handover(event) { if (lives() && event.turn) finish(state, entry, event.turn, { reviewing: true }); },
    };
    const deliver = (type, data, seq) => {
      if (seen.accept(seq, type) && data && typeof data === "object") handlers[type]?.(data);
    };
    const live = App.agentLive.watch({
      chatId: body.chat_id, requestId: body.client_request_id, headers, signal, deliver, cursor: () => seen.last,
      recover: async () => {
        try {
          const saved = await App.withRequestDeadline(async requestSignal => window.streamSSERequest("/agent",
            { ...body, recover_only: true }, requestSignal, {}, { headers: await headers() }), { signal, timeoutMs: 15000 });
          if (saved?.data?.turn) return saved;
          if (saved?.data?.recovery_state === "running") return "running";
          return !saved || saved.status >= 500 || saved.status === 429 ? "offline" : null;
        } catch (_) { return signal.aborted ? null : "offline"; }
      },
    });
    const stream = new AbortController();
    const abortStream = () => stream.abort();
    signal.addEventListener("abort", abortStream, { once: true });
    try {
      let result;
      if (post) {
        const auth = await headers();
        if (!lives() || !current(state)) throw new DOMException("Stopped", "AbortError");
        const streaming = App.withRequestDeadline((requestSignal, onProgress) => window.streamSSERequest("/agent", body, requestSignal,
          Object.fromEntries(Object.keys(handlers).map(type => [type, { receive: (data, seq) => deliver(type, data, seq),
            append: (text, seq) => deliver(type, { text }, seq) }])),
          { headers: auth, onResponse: () => live.responded(), onProgress: () => { onProgress?.(); live.bytes(); } }),
        { signal: stream.signal, timeoutMs: 45000, onIdle: () => { live.reconnect(); return undefined; } });
        const outcome = await Promise.race([streaming.then(value => ({ value }), error => ({ error })),
          live.finished.then(value => ({ value, polled: true }))]);
        if (outcome.polled) abortStream();
        if (outcome.error) {
          if (signal.aborted || (!live.reconnecting && !RESUMABLE.has(outcome.error.streamFailureKind))) throw outcome.error;
          live.reconnect();
          result = await live.finished;
          if (!result) throw outcome.error;
        } else if (outcome.value?.data?.recovery_state === "running") {
          entry.accepted = true;
          live.reconnect();
          result = await live.finished;
        } else result = outcome.value;
      } else {
        live.reconnect();
        result = await live.finished;
      }
      if (signal.aborted) throw new DOMException("Stopped", "AbortError");
      if (result?.data?.token_budget) handlers.quota(result.data);
      const turn = result?.data?.turn || result?.data?.saved_answer?.turn;
      if (!turn) {
        const data = result?.data || {};
        throw App.httpError(result || { status: 0 }, data,
          App.userError(data, { fallback: "The answer couldn’t be completed. Try again." }));
      }
      finish(state, entry, turn);
    } catch (error) {
      // The answer stands; only the last of its review did not arrive.
      if (entry.state === "done") reviewed(entry, entry.turn, true);
      else if (throws) throw error;
      else fail(state, entry, error);
    } finally {
      live.stop();
      signal.removeEventListener("abort", abortStream);
    }
  }

  function finish(state, entry, turn, { reviewing = false } = {}) {
    const first = entry.state !== "done";
    const saved = { ...turn, consensus: turn.consensus || "", ...(entry.review && !turn.agent_review ? { agent_review: entry.review } : {}) };
    if (!first) { reviewed(entry, saved, !reviewing); return; }
    entry.state = "done";
    entry.turn = saved;
    entry.reviewing = reviewing;
    const swap = () => replace(entry);
    const body = entry.body;
    const reveal = App.streamReveal?.active?.() ? App.streamReveal : null;
    if (body?.isConnected && reveal && saved.consensus) {
      reveal.settle(body, saved.consensus, () => { write(body, saved.consensus); setTimeout(swap, 0); });
    } else swap();
    if (view !== state) { state.news = true; sync(); }
    else if (ui) ui.status.textContent = t("Answer ready");
    controls();
  }
  function fail(state, entry, error) {
    if (entry.state === "done" || !current(state)) return;
    const failure = App.errorFields?.(error?.failure || error?.data) || {};
    App.aiConsent?.refused?.(failure);
    // Only a definitive refusal makes the request ID unusable for a manual retry.
    entry.spent = error?.status === 409 && (failure.code === "cancelled" ||
      (failure.code === "answer_unavailable" && failure.recovery_state === "unavailable"));
    entry.state = "failed";
    entry.error = entry.stopped || error?.name === "AbortError" ? "Stopped."
      : failure.code === "sign_in_changed" ? App.connect.card(failure, { device: deviceOf(state) }).body
      : App.userError(error, { fallback: "The answer couldn’t be completed. Try again." });
    replace(entry);
    controls();
  }
  async function stop(state) {
    const entry = running(state);
    if (!entry || entry.state === "stopping") return;
    entry.state = "stopping";
    entry.stopped = true;
    controls();
    const ends = [new Promise(resolve => setTimeout(resolve, STOP_WAIT_MS))];
    if (state.id) {
      ends.push(api(`/agent/chats/${encodeURIComponent(state.id)}/requests/${encodeURIComponent(entry.requestId)}/stop`,
        { method: "POST" }).catch(() => {}));
    } else ends.push(null);
    await Promise.race(ends);
    entry.controller?.abort();
    fail(state, entry, new DOMException("Stopped", "AbortError"));
  }

  // ---- Drawing --------------------------------------------------------------------
  function write(body, text) {
    body.dataset.markdown = text;
    if (window.renderMarkdownStream) window.renderMarkdownStream(body, text);
    else body.textContent = text;
  }

  // The message while it is answered, in the boxes of a finished one.
  function liveNode(entry) {
    const turn = node("article", "thread-history-turn is-agent-turn");
    const question = node("div", "thread-history-question");
    const bubble = node("div", "thread-ask-bubble");
    const words = node("div", "thread-history-question-text");
    question.append(node("h2", "visually-hidden", "Your message"), bubble);
    if (App.fillQuestionText) App.fillQuestionText(words, entry.question);
    else words.textContent = entry.question;
    words.dataset.i18nSkip = "";
    bubble.append(words);
    const answer = node("div", "thread-history-answer agent-answer");
    entry.activity = node("div", "agent-answer-activity");
    entry.body = node("div", "consensus-answer-body thread-history-answer-body");
    answer.append(node("h2", "visually-hidden", "Answer"), entry.activity, entry.body);
    turn.append(question, answer);
    if (entry.text) write(entry.body, entry.text);
    if (entry.state === "failed") answer.append(problem(entry));
    else drawActivity(entry);
    return turn;
  }
  function problem(entry) {
    const line = node("p", "side-chat-problem", entry.error);
    const again = node("button", "side-chat-again", "Try again");
    again.type = "button";
    again.addEventListener("click", () => {
      const state = view;
      if (!state || running(state)) return;
      state.entries = state.entries.filter(other => other !== entry);
      ask(state, entry.question, entry);
    });
    line.append(" ", again);
    return line;
  }
  function drawActivity(entry) {
    entry.activityChanged = false;
    App.agentActivity?.render(entry.activity, { events: entry.events, running: true, status: "running",
      responding: Boolean(entry.text.trim()), answerText: entry.text, streamBody: entry.body, settings: entry.settings || null,
      elapsedMs: Math.max(0, Date.now() - entry.startedAt), runId: entry.requestId });
  }
  // A step can arrive in the same frame as more words. Only the step,
  // a reset or the beginning of the answer needs the whole activity.
  function paint(entry, wordsOnly = false) {
    if (!wordsOnly) entry.activityChanged = true;
    if (entry.frame || !entry.body?.isConnected) return;
    entry.frame = requestAnimationFrame(() => {
      entry.frame = 0;
      if (entry.state !== "running" || !entry.body?.isConnected) return;
      const { body, text } = entry;
      const previous = body.dataset.markdown || "";
      if (previous !== text) {
        if (App.streamReveal?.active?.()) {
          body.dataset.markdown = text;
          App.streamReveal.stream(body, text, shown => window.renderMarkdownStream(body, shown));
        } else write(body, text);
      }
      if (entry.activityChanged || !previous.trim()) drawActivity(entry);
      else if (previous !== text) App.agentActivity?.wrote?.(entry.activity, text);
    });
  }

  function doneNode(entry) {
    const built = App.followup.buildHistoryTurn({ ...entry.turn, execution_mode: "agent", turn_id: "" });
    entry.body = built.node.querySelector(".thread-history-answer-body");
    actions(entry);
    return built;
  }
  // Under a finished answer: Copy (answer-copy.js) and the way into the chat.
  function actions(entry) {
    const { body } = entry;
    if (!body || !entry.turn.consensus.trim()) return;
    App.answerCopy?.button?.(body, { eligible: true });
    const copy = body._copyPill;
    if (!copy) return;
    if (body._takePill) { if (copy.nextElementSibling !== body._takePill) copy.after(body._takePill); return; }
    const take = body._takePill = node("button", "consensus-share-pill side-chat-take");
    take.type = "button";
    take.innerHTML = ICONS.take.replace("<svg ", '<svg class="share-pill-icon" ');
    take.append(node("span", "", "Use in chat"));
    take.title = "Use in chat";
    take.setAttribute("aria-label", "Use in chat");
    take.addEventListener("click", () => {
      App.quote?.whole?.(App.answerCopy?.text?.(entry.body) || entry.turn.consensus, TAKE_CHARS);
      App.trackAppEvent?.("app_side_chat_taken");
      if (document.body.classList.contains("side-chat-covers")) close({ focus: false });
      App.quote?.focusComposer?.();
    });
    copy.after(take);
  }
  // The review of an answer that stands: its words stay the same nodes, so a
  // selection and the place read stay too; a corrected answer is set anew.
  function reviewed(entry, turn, ended) {
    const same = entry.turn?.consensus === turn.consensus;
    entry.turn = turn;
    entry.reviewing = !ended;
    if (!same || !entry.body?.isConnected || !entry.body.classList.contains("is-done")) { replace(entry); return; }
    App.agentReview?.render(entry.body, turn.agent_review, { sources: turn.sources || [], events: turn.agent_activity,
      key: turn.id, question: turn.question, ended, reveal: true });
    actions(entry);
  }

  function place(entry) {
    if (entry.state === "done") {
      const built = doneNode(entry);
      entry.body?.classList.add("is-done");
      return built;
    }
    return { node: liveNode(entry) };
  }
  function release(entry) {
    if (entry.frame) { cancelAnimationFrame(entry.frame); entry.frame = 0; }
    // A live activity owns a repeating clock even when detached.
    App.agentActivity?.dispose?.(entry.activity);
    entry.node = entry.body = entry.activity = null;
  }
  function replace(entry) {
    const old = entry.node;
    if (!old?.isConnected) return;
    release(entry);
    const built = place(entry);
    entry.node = built.node;
    old.replaceWith(built.node);
    built.attached?.();
  }

  // Everything of the chat on screen, at its opening and when it is another.
  function draw() {
    if (!ui || !view) return;
    const list = [];
    for (const entry of view.entries) {
      if (!entry.node?.isConnected || entry.node.parentNode !== ui.list || entry.shown !== view) {
        const built = place(entry);
        entry.node = built.node;
        entry.shown = view;
        list.push(built);
      } else list.push({ node: entry.node });
    }
    const intro = !view.entries.length && !view.loading;
    ui.empty.hidden = !intro || view.failed;
    ui.failed.hidden = !view.failed || !intro;
    const wanted = list.map(item => item.node);
    for (const child of [...ui.list.children]) if (!wanted.includes(child)) child.remove();
    wanted.forEach((child, index) => { if (ui.list.children[index] !== child) ui.list.insertBefore(child, ui.list.children[index] || null); });
    for (const item of list) item.attached?.();
    controls();
  }
  // A sent question stands at the top with room for its answer below
  // (side-chat.css reserves it): nothing scrolls while the answer grows.
  function reveal(entry, smooth = true) {
    const { scroll } = ui || {};
    if (!scroll || !entry?.node?.isConnected) return;
    const top = scroll.scrollTop + entry.node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    scroll.scrollTo?.({ top, behavior: smooth && !App.motion?.reduced?.() ? "smooth" : "auto" });
  }

  function controls() {
    if (!ui || !view) return;
    const busy = running(view);
    const words = ui.input.value.trim();
    const stopping = busy?.state === "stopping";
    ui.send.dataset.icon = busy ? "stop" : "send";
    ui.send.classList.toggle("is-cancel-action", Boolean(busy));
    ui.send.disabled = stopping || (!busy && ((!words && !view.quote) || !view.loaded));
    const label = busy ? "Stop" : "Send";
    if (ui.send.dataset.label !== label) {
      ui.send.dataset.label = label;
      ui.send.title = label;
      ui.send.setAttribute("aria-label", label);
    }
    ui.quote.hidden = !view.quote;
    if (ui.quoteText.textContent !== view.quote) ui.quoteText.textContent = view.quote;
    const answered = view.entries.some(entry => entry.state === "done");
    ui.fresh.hidden = !view.entries.length;
    ui.keep.hidden = !answered || beside()?.temporary === true;
    ui.keep.disabled = Boolean(busy);
    drawModel();
  }
  // Beside the title: who answers now, else who would answer the next question.
  function drawModel() {
    if (!ui || !view) return;
    const pick = running(view)?.modelId ? { model_id: running(view).modelId } : settings();
    const words = (pick.model_id && App.agentChat?.modelLabel?.(pick.model_id)) || "";
    const plan = App.connect?.entry?.(pick)?.plan;
    const family = plan ? App.connect.PROVIDERS[plan]?.family
      : App.agentChat?.consensModels?.().find(model => model.id === pick.model_id)?.provider;
    const known = (App.modelPrefs || []).some(pref => pref.provider === family) ? family : "";
    const key = `${known} ${words}`;
    if (ui.model.dataset.key === key) return;
    ui.model.dataset.key = key;
    ui.model.replaceChildren(...(known ? [App.createModelMark(known)] : []), node("span", "", words));
  }
  function grow() {
    const { input } = ui;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }

  function tool(name, label, handler) {
    const button = node("button", "side-chat-tool");
    button.type = "button";
    button.innerHTML = ICONS[name];
    button.title = label;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", handler);
    return button;
  }
  function build() {
    const panel = node("aside", "side-chat");
    panel.id = "sideChat";
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute("role", "complementary");
    panel.setAttribute("aria-labelledby", "sideChatTitle");
    const head = node("header", "side-chat-head");
    const title = node("h2", "side-chat-title", "On the side");
    title.id = "sideChatTitle";
    const model = node("span", "side-chat-model");
    model.dataset.i18nSkip = "";
    const fresh = tool("fresh", "Start over", startOver);
    const keep = tool("keep", "Keep as its own chat", keepIt);
    const closer = node("button", "side-chat-close close-button");
    closer.type = "button";
    closer.title = "Close";
    closer.setAttribute("aria-label", "Close");
    closer.innerHTML = App.closeIcon?.() || svg('<path d="M6 6l12 12M18 6 6 18"></path>');
    closer.addEventListener("click", () => close());
    head.append(title, model, fresh, keep, closer);

    const scroll = node("div", "side-chat-scroll");
    const empty = node("p", "side-chat-empty", "Ask about this chat without interrupting it. Your questions stay out of it and are gone a day after your last message.");
    const failed = node("p", "side-chat-empty");
    const again = node("button", "side-chat-again", "Try again");
    again.type = "button";
    again.addEventListener("click", () => { if (view) { load(view); draw(); } });
    failed.append(node("span", "", "This couldn’t be loaded."), " ", again);
    const list = node("div", "side-chat-list");
    scroll.append(empty, failed, list);

    const form = node("form", "side-chat-form");
    const field = node("div", "side-chat-field");
    const quote = node("div", "side-chat-quote");
    const quoteText = node("span", "side-chat-quote-text");
    quoteText.dataset.i18nSkip = "";
    const unquote = node("button", "side-chat-unquote close-button");
    unquote.type = "button";
    unquote.setAttribute("aria-label", "Remove quote");
    unquote.innerHTML = App.closeIcon?.() || svg('<path d="M6 6l12 12M18 6 6 18"></path>');
    unquote.addEventListener("click", () => { if (view) { view.quote = ""; controls(); ui.input.focus({ preventScroll: true }); } });
    quote.append(quoteText, unquote);
    const input = node("textarea", "side-chat-input");
    input.rows = 1;
    input.placeholder = "Ask on the side";
    input.setAttribute("aria-label", "Ask on the side");
    input.addEventListener("input", () => { if (view) view.draft = input.value; grow(); controls(); });
    input.addEventListener("keydown", event => {
      if (!App.enterSends?.(event)) return;
      event.preventDefault();
      if (!running(view)) form.requestSubmit();
    });
    const send = node("button", "side-chat-send input-action-btn-primary");
    send.type = "submit";
    send.innerHTML = ICONS.send;
    field.append(quote, input, send);
    form.append(field);
    form.addEventListener("submit", event => { event.preventDefault(); submit(); });
    const status = node("p", "visually-hidden");
    status.setAttribute("role", "status");
    panel.append(head, scroll, form, status);
    panel.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || App.isComposingKey?.(event)) return;
      event.preventDefault();
      close();
    });
    document.body.append(panel);
    return { panel, title, model, fresh, keep, closer, scroll, empty, failed, list, form, quote, quoteText, input, send, status };
  }

  function submit() {
    if (!view) return;
    if (running(view)) { stop(view); return; }
    const typed = ui.input.value.trim();
    if ((!typed && !view.quote) || !view.loaded) return;
    // The format the server knows as someone else's words (composer-quote.js).
    const format = App.quote?.format;
    const question = !view.quote || !format ? typed
      : `${typed ? typed + format.typedMarker : format.quoteOnlyPrefix}${view.quote}${format.close}`;
    ui.input.value = view.draft = view.quote = "";
    grow();
    const last = view.entries.at(-1);
    const retry = last?.state === "failed" && last.question === question ? view.entries.pop() : null;
    ask(view, question, retry);
  }

  function startOver() {
    const state = view;
    if (!state) return;
    if (running(state)) stop(state);
    const before = { entries: state.entries, fresh: state.fresh };
    state.entries.forEach(release);
    const empty = state.entries = [];
    state.fresh = true;
    draw();
    ui.input.focus({ preventScroll: true });
    const undone = () => state.entries !== empty || empty.length > 0 || !state.fresh;
    App.toast?.({ message: "Started over", action: { label: "Undo", onAction() {
      if (undone()) return;
      Object.assign(state, before);
      if (view === state) draw();
    } }, onExpire() {
      // Gone for good, also for the next visit.
      if (undone() || !state.id || !current(state)) return;
      // The next question must join this reset even while its reply is still on the way.
      state.reset = create(state)
        .then(({ chat_id: id }) => {
          if (current(state) && state.entries === empty) { setId(state, id); state.fresh = false; }
        }).catch(() => {}).finally(() => { state.reset = null; });
    } });
  }
  async function keepIt() {
    const state = view;
    if (!state?.id || running(state)) return;
    ui.keep.disabled = true;
    try {
      // Keeping makes a copy. Only Start over replaces the original side chat.
      await App.chatBranch.start({ chatId: state.id, kept: true });
    } catch (error) {
      App.toast?.({ message: App.userError(error, { fallback: "The chat couldn’t be kept. Try again." }), tone: "error" });
    } finally { controls(); }
  }

  // ---- Its place --------------------------------------------------------------------
  function sidebarOffset() {
    return Number.parseFloat(getComputedStyle(document.body).getPropertyValue("--app-sidebar-offset")) || 0;
  }
  const BENEATH = "#appMain, #appSidebar, .app-mobile-header, .skip-link";
  function layout() {
    if (!view) return;
    const phone = matches(PHONE_QUERY);
    const docked = !phone && matches(DOCK_QUERY) && document.documentElement.clientWidth - sidebarOffset() - WIDTH >= MIN_CHAT;
    document.body.classList.toggle("side-chat-docked", docked);
    document.body.classList.toggle("side-chat-covers", phone);
    ui.panel.classList.toggle("is-docked", docked);
    ui.panel.setAttribute("role", phone ? "dialog" : "complementary");
    ui.panel.toggleAttribute("aria-modal", phone);
    for (const element of document.querySelectorAll(BENEATH)) element.inert = phone;
    fitKeyboard();
  }
  // The keyboard of a phone covers the page instead of shrinking it: the
  // sheet takes what is left, so its field stands above the keys. In the
  // iPhone app the visible part never shrinks; there --keyboard-inset
  // (composer-keyboard.js) lifts the field, in side-chat.css.
  function fitKeyboard() {
    if (!ui || App.native?.can("keyboard")) return;
    const screen = view && document.body.classList.contains("side-chat-covers") ? window.visualViewport : null;
    if (!screen) { ui.panel.style.removeProperty("height"); ui.panel.style.removeProperty("top"); return; }
    ui.panel.style.height = `${screen.height}px`;
    ui.panel.style.top = `${screen.offsetTop}px`;
  }
  // The other panels at the right edge give it their place.
  function clearLane() {
    if (App.fileViewer?.isOpen?.()) App.fileViewer.close({ focus: false });
    if (App.workspaceView?.isOpen?.()) App.workspaceView.close({ focus: false });
    if (document.body.classList.contains("answer-reader-docked")) App.answerReader?.close?.({ focus: false });
  }

  function open({ quote = "", trigger = null } = {}) {
    const chat = beside();
    if (!chat) return false;
    syncOwner();
    ui = ui || build();
    const wasOpen = Boolean(view);
    const state = stateOf(chat.chatId);
    if (quote) state.quote = quote;
    if (!wasOpen) {
      clearLane();
      ui.trigger = trigger || document.activeElement;
      App.motion?.cancelLeave?.(ui.panel);
      ui.panel.inert = false;
      ui.panel.hidden = false;
      App.trackAppEvent?.("app_side_chat_opened", { quote: Boolean(quote) });
    }
    const changed = view !== state;
    view = state;
    state.news = false;
    document.body.classList.add("side-chat-open");
    layout();
    load(state);
    if (changed) {
      ui.input.value = state.draft;
      grow();
      draw();
      reveal(state.entries[state.entries.length - 1], false);
      if (state.loading) state.loading.then(() => { if (view === state) reveal(state.entries[state.entries.length - 1], false); });
    } else controls();
    // On a phone the earlier answers would go under the keyboard.
    if (!matches("(pointer: coarse)") || quote || !state.entries.length) ui.input.focus({ preventScroll: true });
    else ui.panel.focus({ preventScroll: true });
    sync();
    return true;
  }
  function close({ focus = true, immediate = false } = {}) {
    if (!view) return;
    const { trigger } = ui;
    view.entries.forEach(release);
    view = null;
    ui.trigger = null;
    document.body.classList.remove("side-chat-open", "side-chat-docked", "side-chat-covers");
    for (const element of document.querySelectorAll(BENEATH)) element.inert = false;
    ui.panel.inert = true;
    const done = () => { ui.panel.hidden = true; ui.panel.inert = false; ui.list.replaceChildren(); fitKeyboard(); };
    if (!immediate && App.motion?.leave) App.motion.leave(ui.panel, done, { token: "sheet-out" });
    else { App.motion?.cancelLeave?.(ui.panel); done(); }
    if (focus && trigger?.isConnected) trigger.focus({ preventScroll: true });
    sync();
  }

  // The glyph at the top right, and the end of the panel with its chat.
  function sync() {
    if (!App.agentChat) return;
    const chat = beside();
    if (view && chat?.chatId !== view.mainId) close({ focus: false });
    else { App.sideButton.sync(); drawModel(); }
  }

  window.addEventListener("consensio:run-registry-change", sync);
  window.addEventListener("consensio:run-mode-change", sync);
  // Whether the chat's computer can do it is known only once it has answered.
  App.connect?.subscribe?.(() => sync());
  function syncOwner() {
    if (uid() !== owner) {
      close({ focus: false, immediate: true });
      for (const state of chats.values()) for (const entry of state.entries) entry.controller?.abort();
      chats.clear();
      if (ui) {
        ui.input.value = ui.quoteText.textContent = ui.status.textContent = "";
        ui.list.replaceChildren();
      }
      owner = uid();
    }
  }
  window.addEventListener("consensio:auth-state", () => {
    syncOwner();
    sync();
  });
  // This file loads after the account is known.
  if (window.__consensioAuthState?.known) syncOwner();
  window.addEventListener("resize", () => { if (view) layout(); });
  window.visualViewport?.addEventListener?.("resize", fitKeyboard);
  window.visualViewport?.addEventListener?.("scroll", fitKeyboard);
  // Another panel that opens at the right edge takes the place back.
  if (typeof MutationObserver === "function") {
    const others = () => ["agent-sidebar-open", "workspace-view-docked", "file-viewer-open", "is-watch-view"]
      .filter(name => document.body.classList.contains(name));
    let before = others();
    new MutationObserver(() => {
      if (!document?.body) return;
      const now = others();
      const opened = now.some(name => !before.includes(name));
      const switched = now.includes("is-watch-view") !== before.includes("is-watch-view");
      before = now;
      if (opened && view) close({ focus: false });
      if (switched) sync();
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const sidebar = document.querySelector(".sidebar");
    if (sidebar) new MutationObserver(() => { if (view) requestAnimationFrame(layout); }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
  }

  App.sideChat = { open, close, toggle: options => (view ? close() : open(options)), isOpen: () => Boolean(view),
    hasNews: chatId => Boolean(!view && chats.get(chatId)?.news), sync, model: drawModel };
})();
