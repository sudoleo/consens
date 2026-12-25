// What the page must know of the reader for model answers before anybody opens
// it (model-answer-reader.js, the later group "answer-reader"): which saved
// questions have answers to read, and their button under each.
//
// App.readerGate: what the reader shares with the time before it: `turns` (the
//   saved question of each .thread-history-turn), fromStored(), findProvider()…
// App.answerReader stands in until the reader is there. A click loads it and
//   then opens; a comparison on screen or a chosen Compare loads it by itself.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  if (!document.querySelector(".response-section")) return;
  const turns = new WeakMap();

  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  function keyFor(turn) {
    if (turn.turn_id) return `turn:${turn.turn_id}`;
    // Old bookmarks have no turn ID. Include both question and answer so two
    // repeated questions with different results cannot share a reading state.
    return `legacy:${JSON.stringify([turn.question, turn.consensus || ""])}`;
  }
  function fromStored(turn) {
    return {
      key: keyFor(turn), question: String(turn.question || ""), runId: null,
      answers: Object.entries(turn.model_answers || {}).map(([provider, raw]) => {
        const item = typeof raw === "string" ? { answer: raw } : raw || {};
        return { provider: String(item.provider || provider), label: String(item.model_label || item.provider || provider),
          text: String(item.answer || ""), sources: Array.isArray(item.sources) ? item.sources : turn.sources || [],
          status: "complete" };
      }).filter(item => item.text.trim())
    };
  }
  function findProvider(model, snapshot) {
    const pref = (App.modelPrefs || []).find(item => normalize(item.key) === normalize(model)
      || normalize(item.responseId) === normalize(model));
    const aliases = { claude: "anthropic", gpt: "openai", muse: "meta" };
    const wanted = aliases[normalize(model)] || normalize(pref?.key || model);
    return snapshot?.answers.find(item => normalize(item.provider) === wanted || normalize(item.label) === normalize(model))?.provider;
  }
  // The row under a saved answer gets its button at once; what it opens is
  // asked for with the click.
  function registerTurn(node, turn, tabs) {
    turns.set(node, turn);
    const count = fromStored(turn).answers.length;
    if (!count) return;
    const button = document.createElement("button");
    button.type = "button"; button.className = "consensus-tab consensus-evidence-action answer-reader-trigger";
    button.setAttribute("aria-controls", "modelAnswerReader"); button.setAttribute("aria-expanded", "false");
    button.innerHTML = '<svg class="consensus-evidence-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h12v10H8l-4 4V4ZM16 8h4v12l-4-4h-4"/></svg>';
    const label = document.createElement("span"); label.className = "consensus-tab-label";
    label.dataset.short = "Answers"; label.dataset.tab = "answers"; label.textContent = "Compare answers";
    const badge = document.createElement("span"); badge.className = "consensus-tab-count"; badge.textContent = String(count);
    const meta = document.createElement("span"); meta.className = "consensus-tab-meta";
    meta.appendChild(badge);
    button.append(label, meta);
    button.addEventListener("click", () => App.answerReader.openStored(node));
    // "Sources" stays the last tab, and it is there already.
    tabs.insertBefore(button, tabs.querySelector('[data-tab="sources"]')?.closest('.consensus-tab') || null);
  }
  function canOpenStored(node, model) {
    const turn = turns.get(node);
    return !!turn && !!findProvider(model, fromStored(turn));
  }

  // ---- Until then ------------------------------------------------------------
  // `shows` is what the page has on screen for the reader to take over (or
  // only its preview on the start screen), `asked` what somebody wants opened.
  // Leaving the chat gives up both.
  let shows = null, previews = false, asked = null;
  // For who compares, the reader is part of the start screen: it does not wait for the first picture.
  const comparing = App.runMode?.preference() === "compare";
  async function load(quiet) {
    if (!await App.later?.load("answer-reader", quiet && comparing ? { shown: true } : { quiet }) || App.answerReader === standIn) return;
    const show = shows, open = asked;
    leave();
    show?.();
    open?.();
  }
  function show(run, preview = false) { shows = run; previews = preview; load(true); }
  function open(run) { asked = run; load(false); return true; }
  function leave() { shows = asked = null; previews = false; }

  const standIn = {
    registerTurn, canOpenStored,
    isLiveOpen: () => false,
    directCounts: () => null,
    directSummary: () => null,
    refreshContext() {},
    reset: leave,
    close() { asked = null; },
    syncPreview(agent, models) {
      // A comparison on screen keeps its place: the composer asks for the preview with every change.
      if (agent || !document.body.classList.contains("is-hero") || App.runRegistry?.visible?.()) { if (previews) shows = null; }
      else show(() => App.answerReader.syncPreview(agent, models), true);
    },
    project(context) { if (context) show(() => App.answerReader.project(context)); },
    showDirectBookmark(bookmark) { show(() => App.answerReader.showDirectBookmark(bookmark)); },
    openPanel: (...given) => open(() => App.answerReader.openPanel(...given)),
    openContext: (snapshot, ...given) => Boolean(snapshot?.renderPanel) && open(() => App.answerReader.openContext(snapshot, ...given)),
    openLive: (...given) => open(() => App.answerReader.openLive(...given)),
    toggleLive: trigger => open(() => App.answerReader.toggleLive(trigger)),
    openStored: (node, ...given) => turns.has(node) && open(() => App.answerReader.openStored(node, ...given)),
  };
  window.addEventListener("consensio:run-registry-change", event => {
    if (["saved-view", "visible-cleared", "reset"].includes(event.detail?.type)) leave();
  });

  App.readerGate = { turns, normalize, keyFor, fromStored, findProvider, registerTurn, canOpenStored };
  App.answerReader = standIn;
  // The answers are read in the reader, never in the boxes behind it.
  document.body.classList.add("answer-reader-ready");
  if (comparing) load(true);
})();
