// The line over a part of an answer that answers a quoted passage: the beginning
// of the quote, at the places quote-refs.js left for it. Held, it shows all of the
// quote; a tap, a click or a key keeps it open. A number the message above does
// not have stays hidden.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const HOLD_MS = 350;
  const refs = document.getElementsByClassName("quote-mark");

  // --- Which words it means ---------------------------------------------------------------

  let known = { question: null, items: [] };
  function itemOf(ref) {
    const turn = ref.closest(".thread-history-turn");
    const asked = turn ? turn.querySelector(":scope > .thread-history-question [data-question]")
      : ref.closest("#agentAnswerBody, #agentAnswerActivity") && document.getElementById("threadAskText");
    const question = asked?.dataset.question || "";
    if (known.question !== question) known = { question, items: App.quote?.split?.(question).items || [] };
    return known.items.length > 1 ? known.items[Number(ref.dataset.quote) - 1] : null;
  }
  function fill() {
    if (pop && !pop.ref.isConnected) close();
    for (const ref of refs) {
      const item = itemOf(ref);
      if (ref.hidden === Boolean(item)) ref.hidden = !item;
      if (!item) continue;
      ref.classList.add("quote-ref");
      const words = item.text.replace(/\s+/g, " ").trim().slice(0, 160);
      if (ref.dataset.words === words) continue;
      ref.dataset.words = words;
      ref.setAttribute("aria-label", App.t("Show quote: {quote}", { quote: words }));
      ref.setAttribute("aria-expanded", String(pop?.ref === ref));
    }
  }

  // --- The quote ----------------------------------------------------------------------------

  let pop = null, press = null;
  function open(ref) {
    if (pop?.ref === ref) return;
    close();
    const item = itemOf(ref), page = document.getElementById("appMain") || document.body;
    if (!item) return;
    const card = Object.assign(document.createElement("div"), { className: "quote-pop" });
    card.setAttribute("role", "status");
    card.dataset.i18nSkip = "";
    card.append(Object.assign(document.createElement("p"), { className: "quote-pop-words", textContent: item.text }));
    if (item.comment) card.append(Object.assign(document.createElement("p"), { className: "quote-pop-comment", textContent: App.t("You: {answer}", { answer: item.comment }) }));
    pop = { ref, card };
    App.popover?.register(card, { close, sheet: false });
    App.popover?.opened(card, { trigger: ref });
    page.append(card);
    // Over the line where there is room: a finger lies on what is below it.
    const at = ref.getBoundingClientRect(), origin = card.getBoundingClientRect();
    const header = Math.max(0, document.querySelector(".app-mobile-header")?.getBoundingClientRect().bottom || 0);
    const { width, height } = card.getBoundingClientRect(), column = (ref.closest(".consensus-answer-body") || page).getBoundingClientRect();
    const above = at.top - header >= height + 14;
    card.style.left = `${Math.max(column.left, Math.min(at.left, column.right - width)) - origin.left}px`;
    card.style.top = `${(above ? at.top - height - 6 : at.bottom + 6) - origin.top}px`;
    card.classList.toggle("is-below", !above);
    ref.setAttribute("aria-expanded", "true");
  }
  function close() {
    if (!pop) return;
    const { ref, card } = pop;
    pop = null;
    ref.setAttribute("aria-expanded", "false");
    App.popover?.closed(card);
    App.popover?.unregister(card);
    card.remove();
  }

  const refAt = event => event.target.closest?.(".quote-ref") || null;
  document.addEventListener("pointerdown", event => {
    const ref = refAt(event);
    if (!ref) { if (pop && !event.target.closest?.(".quote-pop")) close(); return; }
    if (event.button) return;
    // What a long press or a swipe on the answer does (its menu, a quote) is not meant here.
    event.stopPropagation();
    press = { ref, at: performance.now(), stood: pop?.ref === ref };
    open(ref);
  }, true);
  document.addEventListener("pointerup", event => {
    if (!press) return;
    const { ref, at, stood } = press;
    press.over = performance.now();
    if (stood || performance.now() - at >= HOLD_MS || refAt(event) !== ref) close();
  }, true);
  // The finger scrolls.
  document.addEventListener("pointercancel", () => { if (press && !press.over) { press = null; close(); } }, true);
  document.addEventListener("click", event => {
    const ref = refAt(event);
    if (!ref) return;
    event.stopPropagation();
    const pointed = press?.ref === ref && press.over && performance.now() - press.over < 500;
    press = null;
    // From the keyboard, or from a screen reader.
    if (!pointed) { if (pop?.ref === ref) close(); else open(ref); }
  }, true);
  // The field keeps the caret, and a phone its keyboard.
  document.addEventListener("mousedown", event => { if (refAt(event)) event.preventDefault(); }, true);
  document.addEventListener("contextmenu", event => { if (refAt(event)) event.preventDefault(); }, true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && pop) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    } else if (event.repeat && refAt(event) && ["Enter", " "].includes(event.key)) event.preventDefault();
  }, true);
  window.addEventListener("consensio:view-changed", close);
  window.addEventListener("resize", close);

  const page = document.getElementById("appMain") || document.body;
  if (page && typeof MutationObserver === "function") {
    new MutationObserver(() => { if (refs.length || pop) fill(); }).observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "data-question"] });
    // What was drawn before this came.
    fill();
  }
})();
