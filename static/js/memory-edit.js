/** Explicit ask/add/correct actions for selected question and answer text. */
(function () {
  "use strict";

  const state = {
    selection: null,
    intent: "correct",
    busy: false,
    toast: null,
    requestId: null,
    requestFeedback: null,
    returnFocus: null,
    place: null,
    // Account the selection/dialog belongs to ({uid, generation}); the Undo
    // toast keeps its own binding because it outlives the dialog.
    binding: null,
    undoBinding: null,
    // Bumped on every account change; a response from an older epoch is
    // dropped instead of reloading or toasting in the next account's UI.
    epoch: 0,
    controller: null
  };
  const user = () => window.auth?.currentUser?.uid ? window.auth.currentUser : null;
  let nativeMenu = null;

  function authGeneration() {
    const generation = window.App?.authState?.generation;
    return Number.isInteger(generation) ? generation : null;
  }

  function currentBinding() {
    const current = user();
    return current ? { uid: current.uid, generation: authGeneration() } : null;
  }

  // Same rule as auth-session-state.js: the uid must match AND no identity
  // change may have happened in between. A token refresh of the same account
  // changes neither, so it keeps working.
  function bindingIsCurrent(binding) {
    if (!binding) return false;
    if (user()?.uid !== binding.uid) return false;
    const generation = authGeneration();
    return binding.generation === null || generation === null || generation === binding.generation;
  }

  function staleError() {
    const error = new Error("Authentication changed.");
    error.stale = true;
    return error;
  }
  const icons = {
    remember: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3.75a6.25 6.25 0 0 0-3.87 11.16L7.5 19.75l4.5-2.5 4.5 2.5-.63-4.84A6.25 6.25 0 0 0 12 3.75Z"/><path d="M9.5 10.5h5M12 8v5"/></svg>',
    correct: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14.75 5.25 4 4L9.5 18.5l-4.75.75.75-4.75 9.25-9.25Z"/><path d="m12.75 7.25 4 4"/></svg>',
    more: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 12h.01M12 12h.01M18 12h.01"/></svg>',
    close: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>',
    check: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5.5 12.5 4 4 9-9"/></svg>'
  };

  function sourceForNode(node) {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    if (el?.closest("#consensusAnswerBody, #agentAnswerBody, .agent-progress-update, .thread-history-answer, .review-message-text")) return "consensus";
    if (el?.closest(".response-box .collapsible-content, .answer-reader-body")) return "model_answer";
    if (el?.closest(".thread-ask-text, .thread-history-question")) return "question";
    return null;
  }

  function sourceLabel(selection) {
    if (selection?.kind === "consensus") return "Answer";
    if (selection?.kind === "model_answer") return "Model answer";
    return "Your question";
  }

  // Zitieren geht nur, was eine Antwort GESAGT hat. Die eigene Frage noch
  // einmal zu zitieren, um sie zu fragen, waere ein Kreis.
  function canAskAbout(selection) {
    if (!window.App?.quote || !document.getElementById("questionInput")) return false;
    return selection?.kind === "consensus" || selection?.kind === "model_answer";
  }

  // A reviewer's words name it (review-message.js).
  function spoken(text, range) {
    const at = range?.commonAncestorContainer;
    return window.App.reviewMessage?.quoted(at?.nodeType === Node.ELEMENT_NODE ? at : at?.parentElement, text) || text;
  }

  // The passage goes into the side chat's field (side-chat.js); what stands
  // in the chat's own field stays.
  function askOnTheSide() {
    if (!state.selection || !canAskAbout(state.selection)) return;
    if (state.binding ? !bindingIsCurrent(state.binding) : user()) return resetForAuthChange();
    hideMenu();
    const selection = window.getSelection?.();
    const words = spoken(state.selection.text, selection?.rangeCount ? selection.getRangeAt(0) : null);
    selection?.removeAllRanges?.();
    if (state.selection.reader) window.App?.answerReader?.close({ focus: false });
    window.App.sideChat?.open?.({ quote: words });
    window.App?.trackAppEvent?.("app_quote_asked", { source: state.selection.kind, side: true });
  }

  // In a browser the part that holds several passages comes with the first one.
  // False: another chat stands there by now, or it did not load and a single
  // quote would replace what is collected.
  async function collecting() {
    const { selection } = state, chat = window.location.href;
    const there = await window.App.later.load("native-passages");
    return state.selection === selection && window.location.href === chat && (there || !window.App.quote.has());
  }

  async function askAboutSelection() {
    if (!state.selection || !canAskAbout(state.selection)) return;
    if (state.binding ? !bindingIsCurrent(state.binding) : user()) return resetForAuthChange();
    // Selected in the side chat: the question stays there.
    if (state.selection.side) return askOnTheSide();
    hideMenu();
    const selection = window.getSelection?.();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    const words = spoken(state.selection.text, range);
    window.getSelection?.()?.removeAllRanges?.();
    if (state.selection.reader) window.App?.answerReader?.close({ focus: false });
    if (!window.App.native && window.App.later?.ready?.("native-passages") === false && !(await collecting())) return;
    if (window.App.passages?.enabled()) window.App.quote.add(words, range);
    else window.App.quote.set(words);
    // With a mouse the comment is written at the passage itself.
    if (!document.querySelector("dialog[open]") && !window.App.passageNotes?.write()) {
      window.App.quote.claim();
      window.App.quote.focusComposer();
    }
    window.App?.trackAppEvent?.("app_quote_asked", { source: state.selection.kind });
  }

  function ensureUi() {
    if (document.getElementById("memorySelectionMenu")) return;
    const menu = document.createElement("div");
    menu.id = "memorySelectionMenu";
    menu.className = "memory-selection-menu";
    menu.hidden = true;
    menu.setAttribute("role", "toolbar");
    menu.setAttribute("aria-label", "Actions for selected text");
    // Words alone, as short as they are clear; the full name is for a screen
    // reader. Asking is what a selection is for. The memory is changed rarely, so
    // its two actions wait behind the dots and then take the bar.
    menu.innerHTML = `
      <button type="button" class="memory-selection-action" data-selection-group="ask" data-selection-action="ask" aria-label="Ask about this">
        <span>Ask</span>
      </button>
      <button type="button" class="memory-selection-action" data-selection-group="side" data-selection-action="side" aria-label="Ask on the side">
        <span>On the side</span>
      </button>
      <button type="button" class="memory-selection-action memory-selection-more" data-selection-group="more" data-selection-action="more" aria-label="More actions" aria-expanded="false">
        ${icons.more}
      </button>
      <button type="button" class="memory-selection-action" data-selection-group="memory" data-memory-intent="add">
        <span>Remember</span>
      </button>
      <button type="button" class="memory-selection-action" data-selection-group="memory" data-memory-intent="correct">
        <span>Correct memory</span>
      </button>`;

    const backdrop = document.createElement("div");
    backdrop.id = "memoryEditBackdrop";
    backdrop.className = "memory-edit-backdrop";
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <section class="memory-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="memoryEditTitle" aria-describedby="memoryEditDescription">
        <header class="memory-edit-dialog-head">
          <span class="memory-edit-title-icon" id="memoryEditTitleIcon" aria-hidden="true"></span>
          <div>
            <h2 id="memoryEditTitle"></h2>
            <p id="memoryEditDescription"></p>
          </div>
          <button type="button" class="memory-edit-close close-button" aria-label="Close">${window.App?.closeIcon?.() || icons.close}</button>
        </header>
        <div class="memory-edit-dialog-body">
          <div class="memory-edit-context">
            <span class="memory-edit-source" id="memoryEditSource"></span>
            <blockquote id="memoryEditSelection"></blockquote>
          </div>
          <div class="memory-edit-field-head">
            <label for="memoryEditCorrection" id="memoryEditLabel"></label>
            <span id="memoryEditCount" aria-hidden="true">0 / 500</span>
          </div>
          <textarea id="memoryEditCorrection" rows="4" maxlength="500" aria-describedby="memoryEditHelper memoryEditStatus"></textarea>
          <p class="memory-edit-helper" id="memoryEditHelper"></p>
          <p class="memory-edit-status" id="memoryEditStatus" role="status" aria-live="polite"></p>
        </div>
        <footer class="memory-edit-dialog-actions">
          <button type="button" class="memory-edit-cancel">Cancel</button>
          <button type="button" class="memory-edit-submit"><span class="memory-edit-submit-label"></span></button>
        </footer>
      </section>`;

    // The confirmation with its Undo is the app's one notice line
    // (App.toast, notices.js), not a toast of its own.
    document.body.append(menu, backdrop);
    // Focus often stays in the side chat while its selection bar is open.
    // The first Escape belongs to the bar, the next to the panel.
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || menu.hidden || event.defaultPrevented || event.isComposing) return;
      const dialog = event.target?.closest?.('dialog[open], [role="dialog"]');
      if (dialog && !dialog.contains(menu) && !dialog.matches(".side-chat")) return;
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(selectionTimer);
      hideMenu();
      if (state.selection?.side) document.querySelector(".side-chat-input")?.focus({ preventScroll: true });
    }, true);
    document.addEventListener("close", event => {
      if (event.target.contains?.(menu)) hideMenu();
    }, true);
    menu.querySelector("[data-selection-action='ask']")
      ?.addEventListener("click", askAboutSelection);
    menu.querySelector("[data-selection-action='side']")
      ?.addEventListener("click", askOnTheSide);
    menu.querySelector("[data-selection-action='more']")
      ?.addEventListener("click", showMemoryActions);
    menu.querySelectorAll("[data-memory-intent]").forEach(button => {
      button.addEventListener("click", () => openDialog(button.dataset.memoryIntent, button));
    });
    backdrop.querySelector(".memory-edit-close").addEventListener("click", closeDialog);
    backdrop.querySelector(".memory-edit-cancel").addEventListener("click", closeDialog);
    backdrop.querySelector(".memory-edit-submit").addEventListener("click", submitEdit);
    backdrop.addEventListener("click", event => {
      if (event.target === backdrop) closeDialog();
    });
    const textarea = backdrop.querySelector("textarea");
    textarea.addEventListener("input", updateCounter);
    textarea.addEventListener("keydown", event => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !window.App?.isComposingKey?.(event)) submitEdit();
    });
    backdrop.addEventListener("keydown", handleDialogKeys);
  }

  function makeRequestId() {
    return window.crypto?.randomUUID?.()
      || `edit-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function hideMenu() {
    const menu = document.getElementById("memorySelectionMenu");
    if (menu && !menu.hidden) {
      window.App?.motion?.hold?.(menu);
      menu.hidden = true;
    }
  }

  // WebKit can put Copy on either side of the handles. Its frame isn't
  // exposed to the page. Leave room for both on either side of the range.
  const TOUCH_CLEARANCE = 84;

  function touchMenuTop(rect, height, reader) {
    const viewport = window.visualViewport;
    let top = (viewport?.offsetTop || 0) + 10;
    let bottom = top + (viewport?.height || window.innerHeight) - 20;
    if (!reader) {
      const header = document.querySelector(".app-mobile-header")?.getBoundingClientRect();
      const composer = document.querySelector(".input-section")?.getBoundingClientRect();
      if (header?.height) top = Math.max(top, header.bottom + 8);
      if (composer?.height && composer.top > top) bottom = Math.min(bottom, composer.top - 8);
    }
    const below = rect.bottom + TOUCH_CLEARANCE;
    const above = rect.top - TOUCH_CLEARANCE - height;
    if (below + height <= bottom) return below;
    if (above >= top) return above;
    // A selection spanning the screen leaves only the farther edge.
    return bottom - rect.bottom >= rect.top - top ? Math.max(top, bottom - height) : top;
  }

  function selectionActions(text, kind, sourceNode) {
    if (!kind || !text || text.length > 2000) return null;
    const sourceElement = sourceNode?.nodeType === Node.ELEMENT_NODE ? sourceNode : sourceNode?.parentElement;
    const readerDialog = sourceElement?.closest('.answer-reader-dialog[open]');
    const selection = { text, kind, reader: !!readerDialog, side: !!sourceElement?.closest(".side-chat") };
    // Zitieren braucht kein Konto, Memory schon. Bleibt nichts uebrig, bleibt
    // auch das Menue weg — ein Balken mit einem ausgegrauten Rest ist keine
    // Auswahl, sondern eine Werbeflaeche.
    const askable = canAskAbout(selection);
    const rememberable = !!user();
    const beside = askable && !selection.side && Boolean(window.App?.sideButton?.beside());
    return askable || rememberable ? { selection, askable, beside, rememberable, readerDialog } : null;
  }

  function showSelection(text, kind, rect, sourceNode = null, { touch = lastPointer === "touch" || lastPointer === "pen" } = {}) {
    const actions = selectionActions(text, kind, sourceNode);
    if (!actions || !rect) return hideMenu();
    const { selection, askable, beside, rememberable, readerDialog } = actions;
    if (askable && !window.App.native) window.App.later?.load?.("native-passages", { quiet: true });
    state.selection = selection;
    state.binding = currentBinding();
    const menu = document.getElementById("memorySelectionMenu");
    // A modal native reader makes body siblings inert. Keep the toolbar in
    // its dialog until an action returns to the composer or the Memory dialog.
    const menuHost = readerDialog || document.body;
    if (menu.parentElement !== menuHost) menuHost.appendChild(menu);
    showGroups(menu, {
      ask: askable, side: beside, more: rememberable, memory: false
    });
    window.App?.motion?.resume?.(menu);
    menu.hidden = false;
    // Unseen until the frame that has measured it.
    menu.style.visibility = "hidden";
    state.place = () => placeMenu(menu, rect, touch, readerDialog);
    requestAnimationFrame(() => {
      state.place();
      menu.style.visibility = "visible";
    });
  }

  function showGroups(menu, groups) {
    menu.querySelectorAll("[data-selection-group]").forEach(node => {
      node.hidden = !groups[node.dataset.selectionGroup];
    });
    menu.querySelector(".memory-selection-more").setAttribute("aria-expanded", String(groups.memory === true));
  }

  const memoryActionsOpen = () => {
    const menu = document.getElementById("memorySelectionMenu");
    return !!menu && !menu.hidden && !menu.querySelector("[data-memory-intent]").hidden;
  };

  function showMemoryActions() {
    if (!state.selection || !user()) return;
    const menu = document.getElementById("memorySelectionMenu");
    showGroups(menu, { memory: true });
    // The dots are gone from under the focus; the first action takes it.
    menu.querySelector("[data-memory-intent]").focus({ preventScroll: true });
    state.place?.();
  }

  // The mouse's bar stands over the selection: what comes next stays free to
  // read. A tall selection ends where the hand is, so there it stands below.
  const GAP = 6;
  const TALL = 240;

  function placeMenu(menu, rect, touch, readerDialog) {
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const center = rect.left + (rect.width / 2);
    const left = Math.max(10, Math.min(window.innerWidth - menuWidth - 10, center - (menuWidth / 2)));
    const above = rect.top - GAP - menuHeight;
    const below = rect.bottom + GAP;
    const fits = below + menuHeight <= window.innerHeight - 10;
    const top = touch ? touchMenuTop(rect, menuHeight, readerDialog)
      : above >= 10 && !(fits && rect.height > TALL) ? above
        : fits ? below : Math.max(10, above);
    // It comes from the side of the selection.
    menu.style.setProperty("--popover-shift", top < rect.top ? "3px" : "-3px");
    menu.style.setProperty("--popover-origin-y", top < rect.top ? "100%" : "0%");
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function selectedRange() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const kind = sourceForNode(range.commonAncestorContainer);
    return kind ? { range, kind, text: selection.toString().trim() } : null;
  }

  // UIKit asks for actions while building the system Copy menu. Only the
  // titles cross the bridge. Older shells may claim only the current range
  // or none at all. Keep endpoints, not a live Range
  // that would follow subsequent edits or a drag of the handles.
  function sameRange(current) {
    if (!current || !nativeMenu) return false;
    const { range, kind, text } = current;
    return nativeMenu.text === text && nativeMenu.kind === kind
      && nativeMenu.start === range.startContainer && nativeMenu.from === range.startOffset
      && nativeMenu.end === range.endContainer && nativeMenu.to === range.endOffset;
  }

  window.App = window.App || {};
  window.App.selectionMenu = {
    // ``list``: the app shows any action by the title and symbol named here.
    // Without it, an app that knows three of them by their keys.
    open(key, { list = false } = {}) {
      if (state.busy || !document.getElementById("memoryEditBackdrop")?.hidden) return null;
      const current = selectedRange();
      if (!current) return null;
      const { range, kind, text } = current;
      const actions = selectionActions(text, kind, range.commonAncestorContainer);
      if (!actions) return null;
      const items = [
        actions.askable && ["ask", "Ask about this", "arrowshape.turn.up.left"],
        actions.beside && ["side", "Ask on the side", "bubble.right"],
        actions.rememberable && ["add", "Remember", "bookmark"],
        actions.rememberable && ["correct", "Correct memory", "pencil"],
      ].filter(Boolean).map(([action, title, symbol]) => ({ action, title: window.App.t(title), symbol }));
      nativeMenu = {
        key, kind, text, binding: currentBinding(),
        start: range.startContainer, from: range.startOffset,
        end: range.endContainer, to: range.endOffset
      };
      hideMenu();
      return list ? items : Object.fromEntries(items.map(item => [item.action, item.title]));
    },
    choose(key, action) {
      if (!nativeMenu || nativeMenu.key !== key) return;
      const current = selectedRange();
      const valid = sameRange(current);
      const { binding } = nativeMenu;
      nativeMenu = null;
      if (!valid || state.busy || !document.getElementById("memoryEditBackdrop")?.hidden) return;
      if (binding ? !bindingIsCurrent(binding) : user()) return;
      const { range, kind, text } = current;
      const actions = selectionActions(text, kind, range.commonAncestorContainer);
      const allowed = { ask: actions?.askable, side: actions?.beside, add: actions?.rememberable, correct: actions?.rememberable };
      if (!allowed[action]) return;
      state.selection = actions.selection;
      state.binding = binding;
      if (action === "ask") return askAboutSelection();
      if (action === "side") return askOnTheSide();
      window.getSelection().removeAllRanges();
      openDialog(action);
    }
  };

  function captureSelection(event, { touch = lastPointer === "touch" || lastPointer === "pen" } = {}) {
    if (state.busy || !document.getElementById("memoryEditBackdrop")?.hidden) return;
    if (event?.target?.closest?.(".memory-selection-menu, .toast-region")) return;
    const input = event?.target?.closest?.("#questionInput");
    if (input && input.selectionStart !== input.selectionEnd) {
      return showSelection(
        input.value.slice(input.selectionStart, input.selectionEnd).trim(),
        "question",
        input.getBoundingClientRect()
      );
    }
    // The edit menu belongs to the document, even while iOS shows only
    // selection handles. The web textarea above has its own selection.
    if (document.documentElement.classList.contains("native-selection-menu")) return hideMenu();
    const current = selectedRange();
    if (!current || sameRange(current)) return hideMenu();
    const { range, kind, text } = current;
    showSelection(text, kind, range.getBoundingClientRect(), range.commonAncestorContainer, { touch });
  }

  // A finger selects without a mouseup, so after a touch
  // the selection itself is watched: while the handles move the menu
  // waits, once the selection has stood still for a moment it shows; a
  // selection that is gone takes the menu with it (unless the finger is on
  // the menu, whose tap ends the selection).
  const SELECTION_SETTLE_MS = 350;
  let lastPointer = window.App.later?.pointer?.("selection") || (window.matchMedia?.("(pointer: coarse)").matches ? "touch" : "");
  let selectionTimer = 0;

  function onSelectionChange() {
    if (nativeMenu && !sameRange(selectedRange())) nativeMenu = null;
    if (lastPointer !== "touch" && lastPointer !== "pen") return;
    clearTimeout(selectionTimer);
    // The tap on the dots can end the selection (WebKit gives a tapped button
    // no focus either); the two actions keep its text until a tap elsewhere.
    if (memoryActionsOpen()) return;
    const menu = document.getElementById("memorySelectionMenu");
    if (menu && !menu.hidden && window.getSelection()?.toString().trim()) menu.style.visibility = "hidden";
    selectionTimer = setTimeout(() => {
      if (document.activeElement?.closest?.(".memory-selection-menu")) return;
      const text = window.getSelection()?.toString().trim();
      if (!text) { hideMenu(); return; }
      captureSelection(null, { touch: true });
    }, SELECTION_SETTLE_MS);
  }

  function dialogCopy(intent) {
    if (intent === "add") {
      return {
        title: "Remember this",
        description: "Save a lasting fact or preference to your memory.",
        label: "What should consens.io remember?",
        helper: "consens.io adds it as a new memory, or updates the one memory it clearly extends or contradicts. Nothing else changes.",
        placeholder: "For example: I live in Hanover.",
        submit: "Save to Memory",
        busy: "Saving…",
        progress: "Looking for a related memory…"
      };
    }
    return {
      title: "Correct memory",
      description: "Fix one outdated or wrong memory.",
      label: "What should consens.io remember instead?",
      helper: "consens.io updates or deletes the one memory this is about. If none matches, your correction is saved as a new memory.",
      placeholder: "For example: I now work in Hanover.",
      submit: "Update Memory",
      busy: "Updating…",
      progress: "Looking for the matching memory…"
    };
  }

  function openDialog(intent, trigger) {
    hideMenu();
    if (!state.selection || !user()) return;
    if (!bindingIsCurrent(state.binding)) return resetForAuthChange();
    state.intent = intent === "add" ? "add" : "correct";
    state.returnFocus = trigger || null;
    if (state.selection.reader) {
      window.App?.answerReader?.close();
      state.returnFocus = document.activeElement;
    }
    const copy = dialogCopy(state.intent);
    const backdrop = document.getElementById("memoryEditBackdrop");
    const textarea = document.getElementById("memoryEditCorrection");
    document.getElementById("memoryEditTitle").textContent = copy.title;
    document.getElementById("memoryEditDescription").textContent = copy.description;
    document.getElementById("memoryEditTitleIcon").innerHTML = state.intent === "add" ? icons.remember : icons.correct;
    document.getElementById("memoryEditLabel").textContent = copy.label;
    document.getElementById("memoryEditHelper").textContent = copy.helper;
    document.getElementById("memoryEditSource").textContent = sourceLabel(state.selection);
    document.getElementById("memoryEditSelection").textContent = state.selection.text.slice(0, 360) + (state.selection.text.length > 360 ? "…" : "");
    document.querySelector(".memory-edit-submit-label").textContent = copy.submit;
    textarea.placeholder = copy.placeholder;
    textarea.value = state.intent === "add" ? state.selection.text.slice(0, 500) : "";
    textarea.removeAttribute("aria-invalid");
    document.getElementById("memoryEditStatus").textContent = "";
    state.requestId = makeRequestId();
    state.requestFeedback = textarea.value.trim();
    window.App?.motion?.resume?.(backdrop);
    backdrop.hidden = false;
    updateCounter();
    requestAnimationFrame(() => {
      if (backdrop.hidden) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }

  function hideBackdrop() {
    const backdrop = document.getElementById("memoryEditBackdrop");
    window.App?.motion?.hold?.(backdrop);
    backdrop.hidden = true;
  }

  function closeDialog() {
    if (state.busy) return;
    hideBackdrop();
    state.returnFocus?.focus?.();
  }

  function handleDialogKeys(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll("button:not(:disabled), textarea:not(:disabled)")];
    if (!controls.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function updateCounter() {
    const textarea = document.getElementById("memoryEditCorrection");
    const count = textarea?.value?.length || 0;
    const counter = document.getElementById("memoryEditCount");
    if (counter) {
      counter.textContent = `${count} / 500`;
      counter.dataset.near = count >= 400 ? "true" : "false";
    }
    textarea?.removeAttribute("aria-invalid");
    const status = document.getElementById("memoryEditStatus");
    if (status?.dataset.kind === "error") {
      status.textContent = "";
      delete status.dataset.kind;
    }
  }

  function setBusy(busy, message) {
    state.busy = busy;
    const backdrop = document.getElementById("memoryEditBackdrop");
    backdrop.querySelectorAll("button, textarea").forEach(control => { control.disabled = busy; });
    const submit = backdrop.querySelector(".memory-edit-submit");
    submit.classList.toggle("is-busy", busy);
    submit.querySelector("span").textContent = busy ? dialogCopy(state.intent).busy : dialogCopy(state.intent).submit;
    if (message !== undefined) {
      const status = document.getElementById("memoryEditStatus");
      status.textContent = message;
      status.dataset.kind = busy ? "progress" : "";
    }
  }

  function showFieldError(message) {
    const status = document.getElementById("memoryEditStatus");
    const textarea = document.getElementById("memoryEditCorrection");
    status.textContent = message;
    status.dataset.kind = "error";
    textarea.setAttribute("aria-invalid", "true");
    textarea.focus();
  }

  // Every request is bound to the account that made the selection. The token
  // must belong to that account, and the answer is used only while it is
  // still the signed-in account (checked after token, fetch and JSON).
  async function post(path, body, binding) {
    if (!bindingIsCurrent(binding)) throw staleError();
    const authUser = user();
    const token = await authUser.getIdToken();
    if (!bindingIsCurrent(binding)) throw staleError();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    state.controller = controller;
    let response;
    try {
      response = await fetch(path, {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller?.signal
      });
    } catch (error) {
      if (!bindingIsCurrent(binding) || controller?.signal.aborted) throw staleError();
      throw error;
    } finally {
      if (state.controller === controller) state.controller = null;
    }
    // A 2xx that is no JSON (a proxy's page) is no applied edit: readJson
    // throws, and the request id stays for a repeat.
    const data = await window.App.readJson(response);
    if (!bindingIsCurrent(binding)) throw staleError();
    if (!response.ok) throw window.App.httpError(response, data);
    return data;
  }

  // Logout, login or an account switch (e.g. in another tab) closes the
  // dialog, forgets the selection and its request id, hides the old Undo and
  // abandons any in-flight request. Nothing from account A may reach B.
  function resetForAuthChange() {
    nativeMenu = null;
    state.epoch += 1;
    state.controller?.abort?.();
    state.controller = null;
    state.selection = null;
    state.binding = null;
    state.undoBinding = null;
    state.requestId = null;
    state.requestFeedback = null;
    hideMenu();
    const backdrop = document.getElementById("memoryEditBackdrop");
    if (backdrop) {
      if (state.busy) setBusy(false, "");
      backdrop.hidden = true;
      const textarea = document.getElementById("memoryEditCorrection");
      if (textarea) textarea.value = "";
      const selection = document.getElementById("memoryEditSelection");
      if (selection) selection.textContent = "";
    }
    state.toast?.cancel();
    state.toast = null;
  }

  function handleAuthState(event) {
    hideMenu();
    const bound = state.binding || state.undoBinding;
    if (!bound) return;
    const uid = event?.detail?.uid || null;
    const generation = Number.isInteger(event?.detail?.generation) ? event.detail.generation : null;
    const same = uid === bound.uid
      && (generation === null || bound.generation === null || generation === bound.generation);
    if (!same) resetForAuthChange();
  }

  // Another worker still holds this request; its result answers a repeat.
  const RETRY_SAME_REQUEST = new Set(["edit_in_progress", "lease_lost"]);

  async function submitEdit() {
    if (state.busy || !state.selection) return;
    const binding = state.binding;
    // Ownership check BEFORE anything leaves the browser: a selection made
    // under account A must never be submitted with account B's token.
    if (!bindingIsCurrent(binding)) return resetForAuthChange();
    const correction = document.getElementById("memoryEditCorrection").value.trim();
    if (!correction) return showFieldError("Enter what consens.io should remember.");
    // The memory model reads it: the account's one yes first (ai-consent.js),
    // as before a chat's Send; "Not now" keeps the dialog and its text.
    const asked = state.epoch;
    if (window.App?.aiConsent && !(await window.App.aiConsent.ensure())) return;
    if (!bindingIsCurrent(binding)) return resetForAuthChange();
    if (state.busy || asked !== state.epoch) return;
    if (state.requestFeedback !== correction) {
      state.requestId = makeRequestId();
      state.requestFeedback = correction;
    }
    const epoch = state.epoch;
    const intent = state.intent;
    setBusy(true, dialogCopy(intent).progress);
    try {
      const result = await post("/api/my/memory/edit", {
        client_request_id: state.requestId,
        source_kind: state.selection.kind,
        selected_text: state.selection.text,
        correction,
        intent
      }, binding);
      if (epoch !== state.epoch) return;
      if (result.status === "processing") throw new Error("This Memory change is still being made. Try again in a moment.");
      hideBackdrop();
      memoryChanged();
      if (epoch !== state.epoch || !bindingIsCurrent(binding)) return;
      showUndo(result, intent, binding);
      window.App?.trackAppEvent?.("app_memory_ai_edit", { intent, status: "updated" });
    } catch (error) {
      if (error?.stale || epoch !== state.epoch) {
        if (epoch === state.epoch) resetForAuthChange();
        return;
      }
      // The server's own refusal (it names a code) is final for this id: a
      // repeat would only hear "already failed". Without an answer (network,
      // gateway) the edit may have been applied, so the same id stays.
      if (error?.code && !RETRY_SAME_REQUEST.has(error.code)) {
        state.requestId = null;
        state.requestFeedback = null;
      }
      // Refused for want of the consent: the next Save asks.
      window.App?.aiConsent?.refused?.(error);
      showFieldError(window.App.userError(error, { fallback: "Memory couldn’t be updated. Try again." }));
    } finally {
      if (epoch === state.epoch) setBusy(false);
    }
  }

  // Only the saved memories changed: Settings reads its list again, an open
  // edit there keeps its text.
  function memoryChanged() {
    window.dispatchEvent(new CustomEvent("consensio:memory-changed", { detail: { source: "edit" } }));
  }

  // Undo stays in Settings › Memory › Recently changed for 30 days; the
  // notice offers it at most ten seconds (hover and focus hold it longer).
  const UNDO_VISIBLE_MS = 10000;
  function showUndo(result, intent, binding) {
    state.undoBinding = binding;
    state.toast?.cancel();
    const expires = Date.parse(result.undo_expires_at || "");
    const left = Number.isFinite(expires) ? Math.max(0, expires - Date.now()) : UNDO_VISIBLE_MS;
    state.toast = window.App?.toast?.({
      message: intent === "add"
        ? (result.operation === "append" ? "Added to Memory" : result.operation === "replace" ? "Memory updated" : "Saved to Memory")
        : result.operation === "delete" ? "Removed from Memory" : "Memory updated",
      tone: "success",
      duration: Math.max(3000, Math.min(left, UNDO_VISIBLE_MS)),
      action: result.revision_id
        ? { label: "Undo", onAction: handle => undoEdit(result.revision_id, handle, binding, intent) } : null,
    }) || null;
  }

  async function undoEdit(revisionId, handle, binding, intent) {
    const epoch = state.epoch;
    try {
      await post("/api/my/memory/undo", { revision_id: revisionId }, binding);
      if (epoch !== state.epoch) return;
      memoryChanged();
      if (epoch !== state.epoch || !bindingIsCurrent(binding)) return;
      handle.update({ message: "Previous Memory restored", action: null, duration: 2500 });
      window.App?.trackAppEvent?.("app_memory_ai_edit", { intent, status: "undone" });
    } catch (error) {
      if (error?.stale || epoch !== state.epoch) {
        if (epoch === state.epoch) resetForAuthChange();
        return;
      }
      handle.update({ message: window.App.userError(error, { fallback: "Memory couldn’t be restored. Try again." }), tone: "error", action: null, duration: 4000 });
    }
  }

  function bind() {
    ensureUi();
    document.addEventListener("pointerdown", event => {
      if (event.target?.closest?.(".memory-selection-menu")) return;
      if (memoryActionsOpen()) hideMenu();
      lastPointer = event.pointerType || "";
    }, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mouseup", event => setTimeout(() => captureSelection(event), 0));
    document.addEventListener("keyup", event => {
      if (event.key === "Shift" || event.shiftKey) captureSelection(event);
    });
    document.addEventListener("scroll", hideMenu, true);
    window.addEventListener("resize", hideMenu);
    window.addEventListener("consensio:auth-state", handleAuthState);
    // It may come after the selection it is for (bundles.json "selection").
    const selected = String(window.getSelection?.() || "");
    if (selected) setTimeout(() => { if (String(window.getSelection()) === selected) captureSelection(null); }, SELECTION_SETTLE_MS);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
