// =====================================================================
// composer-next.js
// What the person may write next, in grey in the empty field after an answer.
// Tab takes it into the field, on a touch screen the button at its end does.
// It is only ever text to look at: nothing here sends, and what was taken is
// an ordinary draft.
//
// The words come with the answer (turn.suggested_next) or a moment after it
// (heard). They belong to that answer: they are gone once it is no longer
// the last one, and they never come over a draft.
//
// Its own layer, not the placeholder: an empty field is as tall as its
// placeholder (composer-autosize.js), and a placeholder holds no button.
//
// Exports: window.App.nextMessage
//   heard(chat, turn, text)  words that came after the answer; `chat` is the
//                            id of a chat on the user's computer, else ""
//   free(yes)                agent-chat.js: nothing stands in a message's way
//   text()                   what the field shows now, or ""
//   take()                   puts it into the field
//   again()                  something else decides now whether it may stand there
//   asked()                  what a message says so that words come with its answer
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const MOST = 160;
  const KEPT = 40;
  const PUT_AWAY = "consensio.nextMessage.putAway";
  // A field emptied by the page is a message on its way or another chat that
  // comes up: the words before it would flash there.
  const SETTLE_MS = 400;
  // What sets the words where the field's own would stand.
  const SAME = ["font-family", "font-size", "font-weight", "font-style", "font-feature-settings", "letter-spacing", "line-height",
    "padding-left", "padding-right"];
  // Below this the field has no room for words worth reading.
  const NARROW = 210;

  const field = () => document.getElementById("questionInput");
  const touch = window.matchMedia?.("(hover: none), (pointer: coarse)"); // i18n-ignore
  const said = new Map();
  const known = new Set();
  const lapsed = new Set(stored());
  let open = false, shown = null, parts = null, spoken = "", settled = 0, timer = 0;

  function stored() {
    try { return JSON.parse(sessionStorage.getItem(PUT_AWAY) || "[]"); } catch (_) { return []; }
  }
  const cut = set => { if (set.size > KEPT) set.delete(set.keys().next().value); };

  function clean(value) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    // Signs nobody sees would make the draft another one than it looks.
    return text.length <= MOST && !/[\p{Cc}\p{Cf}\p{Co}]/u.test(text.replaceAll("\u200d", "")) ? text : "";
  }

  // The answer the words would follow, with them.
  function current() {
    if (!open || !wanted() || App.isGuestComposer?.()) return null;
    const agent = App.agentChat, registry = App.runRegistry;
    if (!agent?.isSelected() || agent.answering() || registry.opening?.()) return null;
    // The answer asks for a decision: the next word is the person's own (open-questions.js).
    if (App.openQuestions?.of(App.connectTasks?.front?.()).length) return null;
    // A question that failed: the answer before it is not the last word here.
    const run = registry.visible();
    if (run && !run.consensus?.completedTurn) return null;
    const turn = agent.shownTurn();
    const id = turn && String(turn.turn_id || turn.id || "");
    if (!id) return null;
    const key = `${turn.plan_chat || ""} ${id}`;
    const text = clean(said.get(key) || turn.suggested_next);
    return text ? { key, text } : null;
  }
  const wanted = () => App.userSettings?.get?.("suggest_next") !== false;
  const taken = input => Boolean(input.value || input.disabled || App.quote?.has?.() || App.lineNotes?.has?.()
    || window.pendingAttachments?.length);

  function sync() {
    const input = field();
    const one = input ? current() : null;
    if (one && !known.has(one.key)) {
      known.add(one.key);
      cut(known);
      // Somebody already writes something else.
      if (taken(input)) lapsed.add(one.key);
    }
    const wait = settled - performance.now();
    if (one && wait > 0) {
      clearTimeout(timer);
      timer = setTimeout(sync, wait);
    }
    show(one && wait <= 0 && !lapsed.has(one.key) && !taken(input) ? one : null, input);
  }

  function build(input) {
    const layer = document.createElement("div");
    layer.className = "next-message";
    layer.dataset.i18nSkip = "";
    const words = document.createElement("span");
    words.className = "next-message-text";
    words.setAttribute("aria-hidden", "true");
    const button = document.createElement("button");
    button.type = "button";
    // The keyboard has Tab in the field itself.
    button.tabIndex = -1;
    button.className = "next-message-take";
    button.innerHTML = '<kbd class="next-message-key"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h8.5M7.5 4.8 10.7 8l-3.2 3.2M13.5 4v8"/></svg><span>Tab</span></kbd>'
      + '<svg class="next-message-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M17.5 17.5 7 7M7 15.5V7h8.5"/></svg>';
    // The caret stays where it is: a field that loses it folds up on a phone.
    button.addEventListener("pointerdown", event => event.preventDefault());
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", take);
    layer.append(words, button);
    const note = document.createElement("p");
    note.id = "nextMessageNote";
    note.hidden = true;
    const live = document.createElement("p");
    live.className = "visually-hidden";
    live.setAttribute("role", "status");
    for (const part of [note, live]) part.dataset.i18nSkip = "";
    (input.closest(".input-section") || input.parentElement).append(note, live);
    return { layer, words, button, note, live };
  }

  function describe(input, on) {
    const ids = new Set((input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
    if (ids.has("nextMessageNote") === on) return;
    if (on) ids.add("nextMessageNote"); else ids.delete("nextMessageNote");
    if (ids.size) input.setAttribute("aria-describedby", [...ids].join(" "));
    else input.removeAttribute("aria-describedby");
  }

  function show(one, input) {
    if (one?.key === shown?.key && one?.text === shown?.text) return;
    shown = one;
    input?.classList.toggle("has-next-message", Boolean(one));
    if (!one) {
      if (parts) { parts.layer.remove(); parts.live.textContent = ""; }
      if (input) { describe(input, false); if (!input.value) resize(input); }
    } else {
      parts ||= build(input);
      parts.words.textContent = one.text;
      parts.button.setAttribute("aria-label", App.t("Use the suggested message"));
      parts.note.textContent = App.t(touch?.matches ? "Suggested next message: “{text}”" : "Suggested next message: “{text}”. Press Tab to use it.", { text: one.text });
      input.after(parts.layer);
      describe(input, true);
      resize(input);
      fit();
      // The description is read when the field is entered. Who is already in
      // it hears it here, once for this answer.
      if (spoken !== one.key && document.activeElement === input) parts.live.textContent = parts.note.textContent;
      spoken = one.key;
    }
    window.dispatchEvent(new CustomEvent("consensio:next-message"));
  }

  // Words too long for the row get the field's whole width and as many lines
  // as they need (composer-autosize.js). The chat above stays where it is.
  function resize(input) {
    if (!App.sizeQuestionInput) return;
    const change = () => App.sizeQuestionInput(input, { instant: false });
    const box = input.parentElement;
    if (App.chatScroll?.letGo) App.chatScroll.letGo(box, change); else change();
  }

  function fit() {
    const input = field();
    if (!shown || !input) return;
    const style = getComputedStyle(input), { layer } = parts;
    for (const name of SAME) layer.style.setProperty(name, style.getPropertyValue(name));
    // At a computer the words need the room more than the key needs air.
    if (!touch?.matches) layer.style.setProperty("padding-right", "4px");
    // Where the field's own words would stand.
    Object.assign(layer.style, { left: `${input.offsetLeft + input.clientLeft}px`, top: `${input.offsetTop + input.clientTop}px`, width: `${input.clientWidth}px` });
    layer.classList.toggle("is-whole", input.parentElement.classList.contains("is-multiline"));
    layer.classList.toggle("is-narrow", input.clientWidth < NARROW);
  }

  function take() {
    const input = field(), one = shown;
    if (!one || !input) return;
    show(null, input);
    if (App.nativeChat) {
      input.value = one.text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (!App.nativeChat.focus()) input.focus({ preventScroll: true });
    } else {
      App.composer?.expand?.();
      input.focus({ preventScroll: true });
      // Through the browser's own editing, so that undo takes it back.
      if (document.activeElement !== input || !document.execCommand?.("insertText", false, one.text)) {
        input.value = one.text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    input.setSelectionRange(input.value.length, input.value.length);
    App.composerInvite?.began?.("suggestion");
  }

  function putAway() {
    lapsed.add(shown.key);
    cut(lapsed);
    try { sessionStorage.setItem(PUT_AWAY, JSON.stringify([...lapsed])); } catch (_) { /* until the page is loaded again */ }
    sync();
  }

  function heard(chat, turn, text) {
    if (!turn || !clean(text)) return;
    said.set(`${chat || ""} ${turn}`, text);
    cut(said);
    sync();
  }

  // On the document, after everything that takes these keys for itself: the
  // menus of "@" and "/", a window over the chat.
  document.addEventListener("keydown", event => {
    if (!shown || event.target !== field() || event.defaultPrevented || event.repeat || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey
      || App.isComposingKey?.(event) || App.composerKeys?.covered()) return;
    if (event.key !== "Tab" && event.key !== "Escape") return;
    event.preventDefault();
    if (event.key === "Tab") take(); else putAway();
  });
  document.addEventListener("input", event => {
    if (event.target !== field()) return;
    if (!event.target.value && !event.isTrusted && !App.nativeChat?.isEdit(event)) settled = performance.now() + SETTLE_MS;
    sync();
  });
  // An input method writes before the field has a value of its own.
  document.addEventListener("compositionstart", event => { if (event.target === field()) show(null, field()); });
  document.addEventListener("compositionend", event => { if (event.target === field()) sync(); });
  for (const name of ["consensio:run-registry-change", "consensio:attachments-change", "consensio:auth-state"]) window.addEventListener(name, sync);
  App.userSettings?.onChange?.("suggest_next", sync);

  function begin() {
    const input = field();
    if (!input) return;
    // A quote and notes on lines take the message for themselves. They come
    // into the box and go without a word to the page.
    const box = input.parentElement;
    const follow = () => {
      for (const id of ["composerQuote", "composerLines"]) {
        const node = document.getElementById(id);
        if (node) watched.observe(node, { attributes: true, attributeFilter: ["hidden"] });
      }
    };
    const watched = new MutationObserver(() => { follow(); sync(); });
    watched.observe(box, { childList: true });
    follow();
    if (typeof ResizeObserver === "function") {
      const watch = new ResizeObserver(fit);
      for (const node of [input, box]) watch.observe(node);
    }
    sync();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin, { once: true }); else begin();

  App.nextMessage = Object.freeze({ heard, take, again: sync, asked: () => (wanted() ? { suggest_next: true } : {}), text: () => shown?.text || "", free: yes => { open = yes; sync(); } });
})();
