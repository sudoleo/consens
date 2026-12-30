// =====================================================================
// composer-keys.js
// Typing and pasting reach the message field from anywhere in the chat, at a
// computer: nobody has to click into the field first. The field also has the
// caret once the page is there and once a chat is opened with the mouse.
//
// Never a phone or tablet (focus opens their keyboard), and never against
// what the person is doing: words marked for copying, a menu, a window,
// another field, a control reached with Tab, the space bar's scrolling and
// the browser's own shortcuts keep their keys.
//
// Exports: window.App.composerKeys
//   coveredNow()   something lies over the chat (a menu, a window, a drawer)
//   covered()      the same, as it was when the key of this event went down:
//                  a menu that closed on it counts
//   free(target)   a key pressed there belongs to nobody
//   stops(event)   Escape there means the answer that is being written
//   steps(event)   Option/Alt with an arrow there means the next chat
//   number(card)   gives the answers of a question their digits (agent-chat.js)
//   arrive()       the caret goes into the field, unless something has it
//   insert(input, text), isEdit(event)   accepted paste and its fallback guest edit
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const desk = window.matchMedia?.("(hover: hover) and (pointer: fine)");
  const EDITABLE = "input, select, textarea, iframe, [contenteditable]:not([contenteditable='false'])";
  const OVER = "dialog[open]:not(.is-docked), [data-sheet]:not([data-sheet=ghost]), [role=menu], [role=listbox], [role=dialog]:not(.is-docked)";
  const OVER_BODY = ".is-watch-view, .file-viewer-covers, .side-chat-covers, .workspace-view-open:not(.workspace-view-docked), .agent-sidebar-sheet, .answer-reader-modal";

  const field = () => document.getElementById("questionInput");
  const shown = node => node.checkVisibility ? node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : !node.closest("[hidden]");

  function coveredNow() {
    return Boolean(App.popover?.anyOpen?.()) || document.body.matches(OVER_BODY)
      || Boolean(document.querySelector(".sidebar.active"))
      || [...document.querySelectorAll(OVER)].some(shown);
  }
  let covered = false;
  // Before every handler that closes something on this very key.
  window.addEventListener("keydown", event => {
    covered = coveredNow();
    if (!answers(event)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function free(target) {
    if (!target || target === document.body || target === document.documentElement) return true;
    return Boolean(target.closest?.("#appMain, #appSidebar")) && !target.closest(`${EDITABLE}, #agentHold, #orderHold, [role=dialog], dialog`);
  }
  const marked = () => {
    const selection = window.getSelection?.();
    return Boolean(selection && !selection.isCollapsed && String(selection).trim());
  };
  // The field of the chat, where it can be seen and typed into.
  function ready() {
    const input = field();
    // It may still be fading in with the chat that was just opened.
    const there = input && (input.checkVisibility ? input.checkVisibility({ visibilityProperty: true }) : shown(input));
    return desk?.matches && there && !input.disabled && !input.closest("[inert]")
      && !App.dictation?.busy?.() ? input : null;
  }
  function enter(input) {
    App.composer?.expand?.();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }
  // The caret stands in the field because of arrive(), nobody has used it yet.
  let placed = false;
  function arrive() {
    // In a narrow window the field is one small line until somebody writes.
    if (App.composer?.isNarrow?.()) return false;
    const input = ready();
    const active = document.activeElement;
    if (!input || active === input || coveredNow() || marked() || !free(active)) return false;
    enter(input);
    placed = true;
    return true;
  }
  for (const used of ["pointerdown", "keydown", "input"]) {
    // The page itself says "input" of an empty field too, as when a draft is put back.
    document.addEventListener(used, event => { if (event.target === field() && (used !== "input" || field().value)) placed = false; }, true);
  }
  function releaseAutoFocus() {
    if (!placed || !App.composer?.isNarrow?.()) return;
    placed = false;
    const input = field();
    if (input && document.activeElement === input && !input.value) input.blur();
  }
  // WebKit can still report the wide layout during the resize event.
  App.composer?.onNarrowChange?.(releaseAutoFocus);
  window.addEventListener("resize", releaseAutoFocus, { passive: true });

  // Escape in a draft would lose the answer over a slip; from an empty field
  // or from outside it nothing else can be meant.
  function stops(event) {
    if (covered || App.isComposingKey?.(event) || event.shiftKey || marked() || App.dictation?.busy?.() || App.chatSelect?.active?.()) return false;
    const input = field();
    if (event.target === input) return !input.value.trim() && !App.quote?.has?.() && !window.pendingAttachments?.length;
    return free(event.target);
  }

  // In a message the same keys move the caret by paragraphs.
  function steps(event) {
    if (covered) return false;
    return event.target === field() ? !event.target.value : free(event.target);
  }

  // A question of the AI is answered with its digit while the field is empty,
  // several answers with Enter after them. Only a question: a permission and
  // a pause never go through on a single key.
  // An answered card on its way out has no id any more (agent-chat.js leaveHold).
  const QUESTION = ":is(#agentHold[data-id], #orderHold, .order-ask-now.is-keyed):not([hidden]) .agent-ask-card:not(.is-leaving):is(.is-choice, .is-question)";
  const ANSWERS = ".agent-hold-actions > .agent-ask-choice, .agent-ask-row";
  function number(card) {
    if (!card.matches(".agent-ask-card:is(.is-choice, .is-question)")) return;
    [...card.querySelectorAll(ANSWERS)].slice(0, 9).forEach((button, index) => {
      button.dataset.key = String(index + 1);
      button.setAttribute("aria-keyshortcuts", String(index + 1));
    });
  }
  // The answer stands there to be read: on screen, nothing over it, and not
  // left over from the chat before while another one loads.
  function onTop(button) {
    if (App.runRegistry?.opening?.() || !shown(button)) return false;
    const { left, top, width, height } = button.getBoundingClientRect();
    const there = document.elementFromPoint(left + width / 2, top + height / 2);
    return Boolean(there) && button.contains(there);
  }
  function answers(event) {
    const enter = event.key === "Enter";
    if (!enter && !/^[1-9]$/.test(event.key)) return false;
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || App.isComposingKey?.(event) || covered || marked()) return false;
    const card = document.querySelector(QUESTION);
    const input = field();
    if (!card || !desk?.matches || input?.value || App.dictation?.busy?.()) return false;
    const inCard = card.contains(event.target);
    if (event.target !== input && !inCard && !free(event.target)) return false;
    // On a control Enter presses that control.
    if (enter && event.target !== input) return false;
    const button = enter ? card.querySelector(".agent-ask-row[aria-checked=true]") && card.querySelector(".agent-hold-continue")
      : card.querySelector(`[data-key="${event.key}"]`);
    if (!button || !onTop(button)) return false;
    if (!App.holdGuard?.settling(card.parentElement)) button.click();
    return true;
  }

  // Asked when the focus comes: any key makes the browser show the ring, also
  // on a button that was clicked (Send, right before the next message).
  let tabbed = null;
  document.addEventListener("focusin", event => {
    tabbed = event.target.matches?.(":focus-visible") ? event.target : null;
  });
  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || covered || !free(event.target)) return;
    // Option and AltGr write characters (@ on a German keyboard); an input
    // method and a dead key say only that something begins.
    const writes = event.isComposing || event.key === "Process" || event.key === "Dead"
      || (event.key.length === 1 && event.key !== " ");
    const shortcut = event.metaKey || (event.ctrlKey && !event.getModifierState?.("AltGraph"));
    if (!writes || shortcut || marked() || event.target === tabbed) return;
    // The key itself is not touched: the browser writes it where the caret
    // stands when this event is over, so accents, undo and input methods work.
    const input = ready();
    if (input) enter(input);
  });

  // Selecting whole paragraphs can include empty lines after the selection.
  // Keep a single intentional break and leave insertions inside text alone.
  function pastedEnd(text) {
    const last = text.trimEnd().length;
    if (!last || last === text.length) return text;
    const tail = text.slice(last).replace(/\r\n?/g, "\n");
    const first = tail.indexOf("\n");
    return first >= 0 && tail.indexOf("\n", first + 1) >= 0 ? text.slice(0, last + first) : text;
  }

  document.addEventListener("paste", event => {
    if (event.defaultPrevented) return;
    // At the field, its own paste listener has already taken files and
    // oversized text. Leave ordinary pastes to the browser's undo stack.
    if (event.target === field() && desk?.matches) {
      const input = event.target;
      if (input.disabled || input.readOnly || input.selectionEnd !== input.value.length) return;
      const text = event.clipboardData?.getData("text/plain") || "";
      const words = pastedEnd(text);
      if (words !== text) {
        event.preventDefault();
        insert(input, words);
      }
      return;
    }
    if (coveredNow() || !free(event.target)) return;
    const input = ready();
    if (!input) return;
    if (App.pasteGuard?.check(input, event, true)) return;
    const text = String(event.clipboardData?.getData("text/plain") || "");
    if (!text && !event.clipboardData?.files?.length && !Array.from(event.clipboardData?.items || []).some(item => item.kind === "file")) return;
    event.preventDefault();
    enter(input);
    if (App.attachments?.paste?.(event.clipboardData)) return;
    if (text) insert(input, pastedEnd(text));
  });

  // Through the browser's own editing, so that undo takes it back.
  let edit;
  function insert(input, text) {
    if (document.activeElement === input && document.execCommand?.("insertText", false, text)) return;
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    edit = new InputEvent("input", { bubbles: true });
    try { input.dispatchEvent(edit); }
    finally { edit = null; }
  }

  // A chat opened with the mouse; the keyboard goes on from its row.
  document.addEventListener("click", event => {
    const row = event.target.closest?.("#bookmarksContainer .bookmark[data-id]");
    if (!row || event.detail === 0 || event.pointerType === "touch" || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.target.closest(".bookmark-menu-button, .bookmark-settle-button, input") || row.closest(".is-renaming")) return;
    // After the row's own handler, which closes the drawer and may be told
    // that several chats are being picked.
    setTimeout(() => { if (!App.chatSelect?.active?.()) arrive(); }, 0);
  });

  App.composerKeys = Object.freeze({ coveredNow, covered: () => covered, free, stops, steps, number, arrive, insert, isEdit: event => event === edit });
})();
