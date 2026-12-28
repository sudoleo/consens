// =====================================================================
// modal-dialog.js
// App.modalDialog: one way to open and close the app's native <dialog>
// windows: Settings, Help, Feedback, Login, Share/Watch, the early-access
// note, the attachment preview and App.confirm (confirm-dialog.js).
//
// showModal() does the hard part: the page behind becomes inert for focus,
// pointer and screen readers, and a later dialog stacks over an earlier one
// (Help over Settings) without a z-index. This helper adds what every
// dialog here needs on top of that:
//   - focus goes to a sensible control on open and back to the control that
//     opened it on close;
//   - the backdrop closes only a deliberate click on it. A press that starts
//     inside (selecting text in a field) and is released over the backdrop
//     reaches the dialog as a click on itself; that one must not close it
//     and drop what was typed (same guard as the login dialog);
//   - Escape belongs to the open dialog, so a document-level Escape handler
//     behind it (the answer reader, a popover) does not act at the same time;
//   - an open menu or card (App.popover) closes when a dialog opens.
//
// The way in and the way out are drawn by CSS (overlays.css): the dialog
// fades and its surface rises 8px from 98 % in, and the same way back out.
// close() stays synchronous -- the page behind is usable and focus is back
// on the opener at once -- while `display`/`overlay` transition with
// allow-discrete or App.motion.hold keep the closing dialog painted.
//
// On a phone (max-width: 640px) a dialog takes one of two shapes, written
// as data-presentation on the <dialog> when it opens (overlays.css):
//   "sheet"  a short task (confirm, rename, feedback, share, log in, a
//            first step): from the bottom edge, with a grip; the finger
//            pulls it down (App.popover.pull) unless keepOpen() says no;
//   "page"   long content (Settings, Help, archived chats, a preview):
//            over the whole screen, under a calm bar.
// bind(dialog, { presentation }) or data-presentation in the markup choose;
// without either, PAGES are pages and every other dialog is a sheet.
// =====================================================================

(function (window, document) {
  window.App = window.App || {};

  const openers = new WeakMap();
  const options = new WeakMap();
  const openDialogs = new Set();

  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), '
    + 'select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  const PAGES = "#systemPromptModal, #helpModal, #chatArchiveDialog, #attachmentViewerModal";
  const pulled = new WeakSet();

  // With the keyboard up a phone dialog ends at it (overlays.css), and the
  // field the finger chose can end up under that new edge: WebKit scrolled
  // it into view before the dialog got shorter (seen in the iPhone app with
  // the password field). When the dialog changes size, the field comes back
  // into sight inside it.
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(entries => {
    const field = document.activeElement;
    if (!field || !field.matches("input, textarea, [contenteditable='true']")) return;
    if (entries.some(entry => entry.target.open && entry.target.contains(field))) {
      field.scrollIntoView({ block: "nearest" });
    }
  }) : null;

  function native(dialog) {
    return typeof dialog.showModal === "function";
  }

  function focusable(element) {
    return Boolean(element?.isConnected && !element.disabled && !element.closest("[hidden], [inert]"));
  }

  // Safari also uses this hint when restoring focus outside the dialog.
  function give(element, how = {}) {
    const quiet = document.documentElement.hasAttribute("data-by-pointer") && !element.matches("input, textarea, select, [contenteditable]");
    element.focus(quiet ? { ...how, focusVisible: false } : how);
  }

  function focusInside(dialog, target) {
    const chosen = (typeof target === "function" ? target() : target)
      || dialog.querySelector("[autofocus]");
    // Plain focus(): the dialog is fixed, so this only scrolls its own
    // containers (a tab strip, a long body) to the control, never the page.
    if (chosen && dialog.contains(chosen)) {
      give(chosen);
      return;
    }
    // showModal() already ran the dialog focusing steps; only the fallback
    // (engines without it) still needs a first control.
    if (!native(dialog)) dialog.querySelector(FOCUSABLE)?.focus();
  }

  // Tab wraps inside the dialog: from the last control to the first and back
  // with Shift. Without it the browser lets focus leave a modal dialog for
  // its own toolbar, and the next Tab lands at the top of the dialog only
  // after a detour through the address bar.
  function trapTab(dialog, event) {
    const controls = Array.from(dialog.querySelectorAll(FOCUSABLE))
      .filter(element => focusable(element) && element.getClientRects().length > 0);
    if (!controls.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    const outside = !dialog.contains(active) || active === dialog;
    if (event.shiftKey && (active === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  }

  // A streamed message may replace the button or its entire turn while
  // a preview is open. The same file can occur in more than one message.
  function remember(from) {
    const parent = from?.closest("dialog");
    const key = from?.dataset.dialogKey;
    if (!key) return { from, parent };
    const turn = from.closest(".thread-history-turn");
    const scope = parent || from.closest("#helperBar, #threadAsk, #agentAnswer, #threadHistory");
    return { from, parent, key, scope, turnId: turn?.dataset.turnId || turn?.dataset.turnKey };
  }

  function replacement({ key, scope, turnId }) {
    if (!scope?.isConnected || !key) return null;
    return Array.from(scope.querySelectorAll("[data-dialog-key]")).find(node => {
      if (node.dataset.dialogKey !== key || !focusable(node)) return false;
      const turn = node.closest(".thread-history-turn");
      return (turn?.dataset.turnId || turn?.dataset.turnKey) === turnId;
    });
  }

  function restoreFocus(dialog) {
    const saved = openers.get(dialog);
    openers.delete(dialog);
    const active = document.activeElement;
    if (!saved || (active && active !== document.body && !dialog.contains(active))) return;
    const opener = focusable(saved.from) ? saved.from : replacement(saved);
    if (opener) give(opener, { preventScroll: true });
    // With no focus in the remaining dialog even Tab misses its key handler.
    if (saved.parent?.open && !saved.parent.contains(document.activeElement)) {
      const next = Array.from(saved.parent.querySelectorAll(FOCUSABLE))
        .find(node => focusable(node) && node.getClientRects().length);
      give(next || saved.parent);
    }
  }

  function presentation(dialog) {
    const chosen = options.get(dialog)?.presentation || dialog.dataset.presentation;
    return chosen === "page" || chosen === "sheet" ? chosen : dialog.matches(PAGES) ? "page" : "sheet";
  }

  function surfaceOf(dialog) {
    return dialog.querySelector(":scope > .modal-content");
  }

  function phone() {
    return Boolean(window.App.popover?.phone?.());
  }

  // A window belongs to the chat, so it stands over the middle of that and not
  // of the screen, which the sidebar shares. One with a place of its own at an
  // edge, or that needs the whole width, stays where it is.
  function lean(dialog, { glide = false } = {}) {
    const surface = surfaceOf(dialog);
    // The picture viewer fits its picture to the whole window.
    if (!surface || dialog.id === "attachmentViewerModal") return;
    const stood = surface.style.left || "0px";
    surface.style.removeProperty("left");
    if (phone()) return;
    const across = dialog.clientWidth, width = surface.offsetWidth, from = surface.offsetLeft;
    if (Math.abs(across - width - 2 * from) > 2) return;
    const column = document.querySelector(".input-section")?.getBoundingClientRect();
    const middle = column?.width && !document.body.classList.contains("is-watch-view") ? column.left + column.width / 2
      : (across + (parseFloat(getComputedStyle(document.body).getPropertyValue("--app-sidebar-offset")) || 0)) / 2;
    // Without the room for it the middle of the screen is still the calmer place.
    const by = Math.round(middle - across / 2);
    if (by && Math.abs(by) <= from - 16) surface.style.left = `${by}px`;
    const stands = surface.style.left || "0px";
    if (glide && stands !== stood && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      surface.animate?.([{ left: stood }, { left: stands }], { duration: 200, easing: "ease-out" });
    }
  }
  window.addEventListener("resize", () => openDialogs.forEach(dialog => lean(dialog)));
  // The chat has moved aside for a panel, or back.
  document.addEventListener("transitionend", event => {
    if (openDialogs.size && event.target.matches?.(".container")) openDialogs.forEach(dialog => lean(dialog, { glide: true }));
  });
  // One whose content makes it wider or narrower keeps its middle.
  const measured = typeof ResizeObserver === "function" ? new ResizeObserver(entries => {
    for (const { target } of entries) if (target.parentElement?.open) {
      lean(target.parentElement);
      fitTall(target.parentElement);
    }
  }) : null;

  function fitTall(dialog) {
    const surface = surfaceOf(dialog);
    if (surface && phone() && dialog.dataset.presentation === "sheet") window.App.popover.fitTall?.(surface);
    else surface?.removeAttribute("data-sheet-tall");
  }

  // A sheet's grip (overlays.css .sheet-grip) and the finger on it. The
  // grip closes on a tap too, as a button: VoiceOver's double tap.
  function fitSheet(dialog) {
    const surface = surfaceOf(dialog);
    if (!surface || dialog.dataset.presentation !== "sheet") return;
    if (!surface.querySelector(":scope > .sheet-grip")) {
      const grip = document.createElement("div");
      grip.className = "sheet-grip";
      grip.setAttribute("data-sheet-grip", "");
      grip.setAttribute("role", "button");
      grip.setAttribute("aria-label", "Close");
      grip.tabIndex = -1;
      grip.addEventListener("click", () => {
        if (!options.get(dialog)?.keepOpen?.()) close(dialog);
      });
      surface.prepend(grip);
    }
    if (pulled.has(surface) || typeof window.App.popover?.pull !== "function") return;
    pulled.add(surface);
    window.App.popover.pull(surface, {
      backdrop: dialog,
      enabled: () => dialog.open && phone() && dialog.dataset.presentation === "sheet",
      dim: fraction => {
        dialog.toggleAttribute("data-dimmed", fraction !== null);
        if (fraction === null) dialog.style.removeProperty("--dialog-dim");
        else dialog.style.setProperty("--dialog-dim", String(1 - fraction));
      },
      dismiss: () => {
        if (options.get(dialog)?.keepOpen?.()) return false;
        // Keep the hand's position through beforetoggle's style read.
        close(dialog);
        surface.style.removeProperty("translate");
        dialog.removeAttribute("data-dimmed");
        dialog.style.removeProperty("--dialog-dim");
        return true;
      },
    });
  }

  function settle(dialog) {
    if (!openDialogs.delete(dialog)) return;
    if (surfaceOf(dialog)) measured?.unobserve(surfaceOf(dialog));
    restoreFocus(dialog);
    options.get(dialog)?.onClose?.();
  }

  function bind(dialog, config) {
    if (!dialog) return;
    if (options.has(dialog)) {
      // A dialog can be opened before its owner binds it: the login fallback
      // (auth-bootstrap.js) opens #loginModal while firebase.js still loads,
      // and open() binds it without settings. The owner's settings still
      // count once it binds; a bare bind leaves them alone.
      if (config) options.set(dialog, config);
      return;
    }
    options.set(dialog, config || {});

    let pressedOnBackdrop = false;
    dialog.addEventListener("pointerdown", event => {
      pressedOnBackdrop = event.target === dialog;
    });
    dialog.addEventListener("click", event => {
      const deliberate = pressedOnBackdrop && event.target === dialog;
      pressedOnBackdrop = false;
      if (!deliberate) return;
      if (options.get(dialog)?.keepOpen?.()) return;
      close(dialog);
    });
    // Bubbling on the dialog: a control inside that uses Escape itself
    // (and calls preventDefault) still gets it first. What is left belongs
    // to the dialog, not to the document-level Escape handlers behind it.
    // The browser's own cancel step still closes a native modal dialog;
    // stopPropagation does not cancel it.
    dialog.addEventListener("keydown", event => {
      if (window.App.isComposingKey?.(event) ?? event.isComposing) return;
      if (event.key === "Tab" && !event.defaultPrevented) {
        trapTab(dialog, event);
        return;
      }
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (event.defaultPrevented || native(dialog)) return;
      event.preventDefault();
      close(dialog);
    });
    // Also covers Escape, form method="dialog" and direct dialog.close().
    dialog.addEventListener("beforetoggle", event => {
      if (event.newState === "closed" && dialog.open) {
        window.App.motion?.hold?.(dialog, { surface: surfaceOf(dialog) });
      }
    });
    // The queued event can arrive after this same dialog reopened.
    dialog.addEventListener("close", () => { if (!dialog.open) settle(dialog); });
  }

  function open(dialog, { opener, focus } = {}) {
    if (!dialog || dialog.open) return false;
    bind(dialog);
    window.App.motion?.resume?.(dialog);
    const active = document.activeElement;
    // Safari does not focus a clicked button, so the active element can be
    // <body>; the caller's opener is the fallback.
    let from = active && active !== document.body && !dialog.contains(active) ? active : null;
    // A dialog chosen in a menu ("Shared links", "Log out"): the menu goes
    // as the dialog comes, so focus goes back to the control that opened
    // the menu, not into nothing.
    if (from?.closest?.("[data-popover]")) from = window.App.popover?.triggerOf?.(from) || null;
    from = from || opener || window.App.popover?.recentTrigger?.() || null;
    openers.set(dialog, remember(from));
    // One layer at a time: a menu left open would sit under the dialog.
    window.App.popover?.closeAll?.({ reason: "dialog" });
    dialog.dataset.presentation = presentation(dialog);
    fitSheet(dialog);
    if (phone()) resized?.observe(dialog);
    if (native(dialog)) dialog.showModal();
    else dialog.setAttribute("open", "");
    openDialogs.add(dialog);
    lean(dialog);
    fitTall(dialog);
    if (surfaceOf(dialog)) measured?.observe(surfaceOf(dialog));
    focusInside(dialog, focus);
    return true;
  }

  function close(dialog) {
    if (!dialog?.open) return false;
    // Older WebKit has dialog.close() without the beforetoggle event.
    if (!("onbeforetoggle" in dialog)) window.App.motion?.hold?.(dialog, { surface: surfaceOf(dialog) });
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
    // The close event is queued as a task; settle now, so focus is back on
    // the opener before the caller's next line runs. The event then finds
    // nothing left to do.
    settle(dialog);
    return true;
  }

  function isOpen(dialog) {
    return Boolean(dialog?.open);
  }

  window.App.modalDialog = { bind, open, close, isOpen };

  // The one close cross (foundation.css .close-button/.close-icon): a drawn
  // X, never the "×"/"✕" glyphs of two different fonts.
  const CLOSE_ICON = '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M4 4l8 8M12 4l-8 8"/></svg>';
  window.App.closeIcon = () => CLOSE_ICON;
})(window, document);
