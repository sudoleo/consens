// =====================================================================
// popover.js
// App.popover: the menus and cards that open at a control — the (+) menu,
// the model menu, the account menu, the "…" menus, the token card, the
// card of a marked sentence. Each module keeps its own markup and its own
// open/close; this module makes them one family:
//
//   - exactly one is open: opening one closes every other (and a dialog
//     opening closes them all), even when the opener stopped its click;
//   - each comes from its control and goes back to it (overlays.css draws
//     the motion; this sets the direction from where the control sits);
//   - the keyboard works the same in every menu: focus goes in, arrows
//     and Home/End move, Escape closes and gives focus back, Tab leaves;
//   - on a phone (max-width: 640px) every one of them is a bottom sheet:
//     the same element, lifted into the top layer, full width at the
//     bottom edge, with a grip, a scrim, and the finger to pull it down.
//     The module notices nothing (see "Sheets" below).
//
//   const pop = App.popover.register(panel, { close: opts => myClose(opts) });
//   // in myOpen():   App.popover.opened(panel, { trigger });   (before showing)
//   // in myClose():  App.popover.closed(panel);
//   App.popover.menuKeys(panel, { items: () => [...], close, opener });
//   App.popover.focusItem(panel, items, 0 | -1);
//   App.popover.closeAll({ except });
//   App.popover.leave(panel, () => panel.remove());   // a menu that is removed
//   App.popover.triggerOf(el)      the control the popover around `el` came from
//   App.popover.recentTrigger()    that control for a popover closed in the last second
//   App.popover.turn(panel, draw, { back })   a menu that draws its next level
//                                  in place: on a phone the level slides in
//   A [data-sheet-page] can turn with a horizontal swipe. Its ordinary
//   [data-step=prev|next] buttons decide which steps are available.
//   App.popover.sheet()            the popover shown as a sheet, or null
//
// A popover that is its own sheet on a phone already (the card of a marked
// sentence, the sources of a pill: they carry .is-modal) or that must stay
// where it is says so with register(el, { sheet: false }) or
// data-popover-sheet="off".
//
// Loaded in the "auth" group (the overlay modules), before firebase.js (the account menu).
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const registry = new Map(); // element -> { close }
  const openSet = new Set();
  // The control each popover came from, and the one that closed last: a
  // dialog chosen in a menu gives focus back to the menu's control when it
  // closes, as the menu item is gone by then (modal-dialog.js).
  const triggers = new WeakMap();
  const unsheeted = new WeakSet();
  let lastClosed = null;

  function register(element, { close, sheet: asSheet = true } = {}) {
    if (!element) return null;
    registry.set(element, { close: typeof close === "function" ? close : null });
    element.setAttribute("data-popover", "");
    if (asSheet === false) unsheeted.add(element);
    return {
      opened: options => opened(element, options),
      closed: () => closed(element),
    };
  }

  function unregister(element) {
    registry.delete(element);
    closed(element);
  }

  // A popover sits above its control when the control is in the lower half
  // of the window (the composer in a thread, the sidebar footer), below it
  // otherwise; it comes out of the control and goes back into it.
  function aim(element, trigger) {
    const rect = trigger?.getBoundingClientRect?.();
    if (!rect || !(rect.width || rect.height)) {
      element.style.removeProperty("--popover-shift");
      element.style.removeProperty("--popover-origin-y");
      return;
    }
    const viewport = window.visualViewport;
    const height = viewport?.height || window.innerHeight || 0;
    const above = rect.top + rect.height / 2 > (viewport?.offsetTop || 0) + height / 2;
    element.style.setProperty("--popover-shift", above ? "4px" : "-4px");
    element.style.setProperty("--popover-origin-y", above ? "100%" : "0%");
  }

  function closeAll({ except = null, reason = "other" } = {}) {
    for (const element of Array.from(openSet)) {
      if (element === except) continue;
      if (!element.isConnected) { openSet.delete(element); continue; }
      closed(element);
      try {
        registry.get(element)?.close?.({ reason, focus: false });
      } catch (error) {
        console.error("Closing a popover failed:", error);
      }
    }
  }

  function opened(element, { trigger = null } = {}) {
    if (!element) return;
    if (!registry.has(element)) register(element);
    closeAll({ except: element });
    // The same element can return before its old level has slid away.
    const previous = sheets.get(element);
    if (previous && previous !== current) {
      previous.remove = null;
      previous.refocus = false;
      finish(previous);
    }
    App.motion?.cancelLeave?.(element);
    App.motion?.resume?.(element);
    aim(element, trigger);
    if (trigger) triggers.set(element, trigger);
    else triggers.delete(element);
    openSet.add(element);
    settleSheetSoon();
  }

  function closed(element) {
    if (openSet.delete(element)) {
      lastClosed = { trigger: triggers.get(element) || null, at: Date.now() };
      if (current?.el !== element) App.motion?.hold?.(element);
    }
    // Synchronously: the module may move the focus into the page right
    // after closing (Rename focuses the chat's title field), and an inert
    // page would refuse it.
    if (current?.el === element && !current.leaving) letGo(current);
    settleSheetSoon();
  }

  // The control `element` (a popover, or anything inside one) came from.
  function triggerOf(element) {
    const popover = element?.closest?.("[data-popover]");
    return (popover && triggers.get(popover)) || null;
  }

  // The control of the popover that closed in the last moment (a menu item
  // that closes its menu before it opens a dialog), or null.
  function recentTrigger(within = 1000) {
    if (!lastClosed || Date.now() - lastClosed.at > within) return null;
    return lastClosed.trigger?.isConnected ? lastClosed.trigger : null;
  }

  function isOpen(element) {
    return openSet.has(element);
  }

  function anyOpen() {
    for (const element of openSet) if (element.isConnected) return true;
    return false;
  }

  function visibleItems(container, selector) {
    return Array.from(container.querySelectorAll(selector)).filter(item =>
      !item.disabled && !item.closest("[hidden]") && item.getClientRects().length > 0);
  }

  const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], '
    + 'button, input:not([type="hidden"]), a[href]';

  function itemsOf(container, items) {
    const list = typeof items === "function" ? items() : items;
    return Array.isArray(list) ? list.filter(Boolean) : visibleItems(container, ITEM_SELECTOR);
  }

  function revealItem(container, target) {
    // ArrowUp can choose the last row before the phone sheet has its grip
    // and final height. takeFocus will reveal it after the sheet is raised.
    if (sheetable(container) && current?.el !== container) return;
    if (container.scrollHeight > container.clientHeight) {
      target.scrollIntoView?.({ block: "nearest", inline: "nearest", container: "nearest" });
    }
  }

  function focusItem(container, items, index) {
    const list = itemsOf(container, items);
    if (!list.length) return false;
    const target = list[((index % list.length) + list.length) % list.length];
    target.focus({ preventScroll: true });
    revealItem(container, target);
    return true;
  }

  // The account menu's keyboard, for every menu: the arrows wrap, Home/End
  // jump, Escape closes and hands focus back to the opener, Tab leaves the
  // menu (and closes it) for what follows its opener. A sheet keeps Tab inside
  // (onSheetKey).
  function menuKeys(container, { items = null, close, opener = null } = {}) {
    if (!container || container.__popoverKeys) return;
    container.__popoverKeys = true;
    container.addEventListener("keydown", event => {
      if (event.defaultPrevented || event.isComposing) return;
      const list = itemsOf(container, items);
      const index = list.indexOf(document.activeElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        // A focused field (a search box in a menu) keeps its own arrows.
        if (document.activeElement?.matches?.("textarea, input[type='text'], input[type='search']")) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        focusItem(container, list, index < 0 ? (step > 0 ? 0 : -1) : index + step);
      } else if (event.key === "Home" || event.key === "End") {
        if (document.activeElement?.matches?.("textarea, input[type='text'], input[type='search']")) return;
        event.preventDefault();
        focusItem(container, list, event.key === "Home" ? 0 : -1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close?.({ reason: "escape", focus: true });
        const back = typeof opener === "function" ? opener() : opener;
        if (back?.isConnected && !container.contains(back)) back.focus({ preventScroll: true });
      } else if (event.key === "Tab") {
        // The key goes on from the opener: a menu drawn at the end of the
        // page would send it to the page's start.
        const back = typeof opener === "function" ? opener() : opener;
        if (back?.isConnected && !container.contains(back)) back.focus({ preventScroll: true });
        close?.({ reason: "tab", focus: false });
      }
    });
  }

  // A menu that is built on open and removed on close leaves the same way
  // the others do (overlays.css: [data-popover].is-leaving).
  function leave(element, done) {
    closed(element);
    // A temporary menu must survive a sheet turn as well as a dismissal.
    if (current?.el === element) {
      current.remove = done;
      return;
    }
    if (App.motion?.leave) App.motion.leave(element, done);
    else done?.();
  }

  // =====================================================================
  // Sheets
  //
  // On a phone the open popover is presented as a bottom sheet, in place:
  // the module's own element goes into the top layer (popover="manual"),
  // so its markup, its listeners and its CSS context stay as they are and
  // no transformed or clipping ancestor (the drawer, the composer) can cut
  // it. overlays.css ("Sheets") gives it the sheet's shape with
  // [data-sheet]; the inline places modules write for their desktop
  // position lose to it.
  //
  //   data-sheet="start"  lower edge before its first frame
  //   data-sheet="in"     shown; the finger may move it (inline translate)
  //   data-sheet="out"    on its way down (the module closed it)
  //   data-sheet="ghost"  the level that leaves sideways when the sheet
  //                       turns to another one (turn(), or a menu that
  //                       opens another menu in its place: + → Reasoning)
  //
  // The decision waits for a microtask after opened()/closed(): modules
  // call opened() before they show the element (some before they even
  // attach it), and a menu that opens another closes itself first. Seen
  // together, close + open in one task is one sheet turning to its next
  // level, never a sheet going down and another coming up.
  // =====================================================================
  const PHONE = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 640px)") : null;
  const GRIP_SELECTOR = "[data-sheet-grip], [data-sheet-head]";
  const DIALOG_SHEET = 'dialog[open][data-presentation="sheet"] > .modal-content';
  // Rows that pick something; a row that leads to another level is not a
  // choice yet (its chevron says so).
  const CHOICE = '[role="option"], [role="menuitemradio"], [aria-pressed]';
  const TOGGLE = '[role="switch"], [role="menuitemcheckbox"], input[type="checkbox"]';
  const LEADS_ON = '[aria-haspopup], .model-picker-custom-option, .model-picker-row-open, .model-picker-group-option, '
    + '.model-picker-back-option, [data-picker-level]';
  const TEXT_FIELD = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], '
    + 'input[type="url"], input[type="password"], input[type="number"], input[type="tel"], [contenteditable="true"]';
  // Never made inert behind a sheet: the sheet's own parts and the notice
  // line, whose Undo must stay in reach.
  const STAYS_LIVE = ".sheet-scrim, [data-sheet], .toast-region, script, style, link, template";
  const KEYBOARD_MIN_PX = 120;

  const sheets = new WeakMap();
  let current = null;   // { el, root, scrim, grip, end, inert, ... }
  let settleQueued = false;

  function phone() {
    return Boolean(PHONE?.matches);
  }

  function haptic(kind) {
    try { App.haptic?.(kind); } catch (_) { /* the bridge is optional */ }
  }

  function motionMs(name) {
    return App.motion?.ms ? App.motion.ms(name) : ({ sheet: 300, "sheet-out": 200, state: 200 })[name] || 200;
  }

  function reducedMotion() {
    return Boolean(App.motion?.reduced?.());
  }

  // While a sheet begins to rise, a tap on the dim was meant for what was
  // there a moment ago. In the app the sheet covers most of its way in the
  // first half, and a tap after that is an answer to it.
  function dimWait() {
    const app = document.documentElement.classList.contains("native-app");
    return app ? motionMs("sheet") / 2 : motionMs("sheet");
  }

  function sheetable(element) {
    return phone() && element.isConnected && !unsheeted.has(element)
      && element.getAttribute("data-popover-sheet") !== "off"
      && !element.classList.contains("is-modal");
  }

  function shown(element) {
    if (!element.isConnected || element.hidden || element.classList.contains("is-leaving")) return false;
    return element.getClientRects().length > 0;
  }

  function settleSheetSoon() {
    if (settleQueued) return;
    settleQueued = true;
    queueMicrotask(() => {
      settleQueued = false;
      settleSheet();
    });
  }

  let retries = 0;
  function settleSheet() {
    let want = null;
    let waiting = false;
    for (const element of openSet) {
      if (!sheetable(element)) continue;
      if (shown(element)) { want = element; break; }
      waiting = true;
    }
    // Opened but not drawn yet (a module that shows it a frame later).
    if (!want && waiting && retries < 2) {
      retries += 1;
      window.requestAnimationFrame(settleSheetSoon);
    } else {
      retries = 0;
    }
    if (current && current.el === want) {
      if (current.leaving) revive(current);
      return;
    }
    const from = current;
    if (from && !from.leaving) letGo(from);
    if (!want) {
      if (from && !from.down) goDown(from);
      return;
    }
    // Still on screen: the new level takes its place, scrim and all.
    const handoff = from && !from.down && from.el.isConnected ? from : null;
    if (from && !handoff && !from.down) goDown(from);
    present(want, handoff);
  }

  // ---- In -------------------------------------------------------------

  function present(element, from = null) {
    const root = element.closest("dialog[open]") || document.body;
    const record = {
      el: element, root, scrim: null, grip: null, end: null, inert: [], observer: null, resize: null,
      leaving: false, down: false, timer: 0, height: 0, gliding: false, addedPopover: false, addedTabindex: false,
      risingUntil: from ? 0 : performance.now() + motionMs("sheet"),
      dimUntil: from ? 0 : performance.now() + dimWait(),
      display: "", listeners: [],
    };
    current = record;
    sheets.set(element, record);
    const fromBox = from ? from.el.getBoundingClientRect() : null;
    record.display = getComputedStyle(element).display;

    if (from?.scrim && from.root === root) {
      record.scrim = from.scrim;
      from.scrim = null;
    } else {
      record.scrim = makeScrim(root);
    }
    if (from) turnAway(from);

    element.setAttribute("data-sheet", from ? "in" : "start");
    addChrome(record);
    raise(record.scrim, record);
    raise(element, record);
    if (from) {
      // The old level goes on top again: it slides away over the new one.
      lower(from.el);
      raise(from.el, null);
      fitTall(element);
    } else {
      // Establish the lower edge before the first frame. One CSS transition
      // can reverse during either leg, including a tap while still rising.
      fitTall(element);
      void element.offsetHeight;
      element.setAttribute("data-sheet", "in");
    }
    takeFocus(record);
    makeInert(record);
    listen(record);
    fitKeyboard(record);
    record.scrim.setAttribute("data-state", "in");

    if (from) {
      element.scrollTop = 0;
      slide(record, from.el, { from: { x: 0, opacity: 1, next: null, height: fromBox?.height || 0 }, back: false,
        done: () => finish(from) });
    }
  }

  function makeScrim(root) {
    const scrim = document.createElement("div");
    scrim.className = "sheet-scrim";
    scrim.setAttribute("aria-hidden", "true");
    scrim.setAttribute("data-state", "in");
    const dismiss = () => {
      if (current && !current.leaving && performance.now() >= current.dimUntil) requestClose(current, "scrim");
    };
    scrim.addEventListener("click", dismiss);
    // A finger closes it as it lifts, not by the click WebKit makes of the
    // tap: in the iPhone app that click did not always come, and the sheet
    // stayed. preventDefault keeps a late click from landing on what the
    // scrim uncovers.
    let touch = null;
    scrim.addEventListener("touchstart", event => {
      const point = event.touches.length === 1 ? event.touches[0] : null;
      touch = point ? { x: point.clientX, y: point.clientY } : null;
    }, { passive: true });
    scrim.addEventListener("touchend", event => {
      const point = event.changedTouches?.[0];
      const tap = touch && point && Math.hypot(point.clientX - touch.x, point.clientY - touch.y) < 10;
      touch = null;
      if (!tap) return;
      if (event.cancelable) event.preventDefault();
      dismiss();
    }, { passive: false });
    scrim.addEventListener("touchmove", event => { if (event.cancelable) event.preventDefault(); }, { passive: false });
    root.append(scrim);
    return scrim;
  }

  // Into the top layer, where no ancestor's transform or overflow reaches.
  // Engines without popovers keep it fixed in place (overlays.css).
  function raise(node, record) {
    if (typeof node.showPopover !== "function") return;
    if (!node.hasAttribute("popover")) {
      node.setAttribute("popover", "manual");
      if (record && node === record.el) record.addedPopover = true;
      node.__sheetPopover = true;
    }
    try {
      if (!node.matches(":popover-open")) node.showPopover();
    } catch (_) { /* detached in the meantime */ }
  }

  function lower(node) {
    try {
      if (node.matches?.(":popover-open")) node.hidePopover();
    } catch (_) { /* already gone */ }
  }

  // The grip on top, a soft end at the bottom: both are the sheet's own
  // and come back when a module redraws its menu (innerHTML = "").
  function addChrome(record) {
    const { el } = record;
    const grip = document.createElement("div");
    grip.className = "sheet-grip";
    grip.setAttribute("data-sheet-grip", "");
    grip.setAttribute("role", "button");
    grip.setAttribute("aria-label", App.t ? App.t("Close") : "Close");
    grip.tabIndex = -1;
    grip.addEventListener("click", event => {
      event.stopPropagation();
      if (current?.el === el && !current.leaving) requestClose(current, "grip");
    });
    const end = document.createElement("div");
    end.className = "sheet-end";
    end.setAttribute("aria-hidden", "true");
    record.grip = grip;
    record.end = end;
    placeChrome(record);
    record.observer = typeof MutationObserver === "function" ? new MutationObserver(() => {
      if (current !== record || record.leaving) return;
      placeChrome(record);
      edges(record);
    }) : null;
    record.observer?.observe(el, { childList: true });
    record.resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => { glideHeight(record); keepField(record); }) : null;
    record.resize?.observe(el);
  }

  function placeChrome(record) {
    const { el, grip, end } = record;
    if (el.firstElementChild !== grip) el.prepend(grip);
    if (el.lastElementChild !== end) el.append(end);
  }

  function removeChrome(record) {
    record.observer?.disconnect();
    record.resize?.disconnect();
    record.grip?.remove();
    record.end?.remove();
  }

  function takeFocus(record) {
    const { el } = record;
    if (el.contains(document.activeElement)) {
      if (el !== document.activeElement) revealItem(el, document.activeElement);
      return;
    }
    if (!el.hasAttribute("tabindex")) {
      el.tabIndex = -1;
      record.addedTabindex = true;
    }
    try { el.focus({ preventScroll: true }); } catch (_) { /* not focusable here */ }
  }

  // Everything beside the sheet's path to its root, so focus and the
  // screen reader stay in the sheet (the scrim already takes every touch).
  function makeInert(record) {
    let node = record.el;
    while (node && node !== record.root && node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node || sibling.inert || sibling.matches(STAYS_LIVE)) continue;
        sibling.inert = true;
        record.inert.push(sibling);
      }
      node = node.parentElement;
    }
  }

  function releaseInert(record) {
    for (const node of record.inert) node.inert = false;
    record.inert = [];
  }

  function on(record, target, type, handler, options) {
    target.addEventListener(type, handler, options);
    record.listeners.push(() => target.removeEventListener(type, handler, options));
  }

  function listen(record) {
    const { el } = record;
    on(record, el, "scroll", () => edges(record), { passive: true });
    record.listeners.push(pull(el, {
      backdrop: record.scrim,
      enabled: () => current === record && !record.leaving,
      dim: fraction => {
        if (!record.scrim) return;
        record.scrim.toggleAttribute("data-dragging", fraction !== null);
        if (fraction === null) record.scrim.style.removeProperty("opacity");
        else record.scrim.style.opacity = String(1 - fraction);
      },
      dismiss: () => {
        requestClose(record, "drag");
        return record.leaving;
      },
    }));
    on(record, el, "click", onSheetClick, true);
    on(record, el, "focusin", () => fitKeyboard(record));
    on(record, el, "focusout", () => window.setTimeout(() => fitKeyboard(record), 0));
    on(record, document, "keydown", onSheetKey, true);
    const viewport = window.visualViewport;
    if (viewport) {
      on(record, viewport, "resize", () => fitKeyboard(record));
      on(record, viewport, "scroll", () => fitKeyboard(record));
    }
    on(record, window, "consens-native:keyboard", () => fitKeyboard(record));
    edges(record);
  }

  function unlisten(record) {
    for (const off of record.listeners) off();
    record.listeners = [];
  }

  // A sheet that covers nearly the whole page stands on its edges, a lower
  // one floats (native-glass.css). Two bounds: standing it is wider and so a
  // little lower, which must not make it float again.
  function fitTall(surface) {
    const share = surface.offsetHeight / (window.innerHeight || Infinity);
    surface.toggleAttribute("data-sheet-tall", share > (surface.hasAttribute("data-sheet-tall") ? 0.74 : 0.8));
  }

  // The soft edges show only where there is more to scroll to.
  function edges(record) {
    const { el } = record;
    const up = el.scrollTop > 1;
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    el.toggleAttribute("data-sheet-up", up);
    el.toggleAttribute("data-sheet-down", down);
  }

  // A field in the sheet: the sheet ends at the keyboard and takes all the
  // room it may have. composer-keyboard.js's --keyboard-inset on <body>
  // wins where it is set (overlays.css); this measures the same edge. In the
  // iPhone app the visible viewport stays the page's: nothing to measure,
  // and only the app's word says when the keyboard moves.
  function fitKeyboard(record) {
    if (current !== record || record.leaving) return;
    const { el } = record;
    const viewport = window.visualViewport;
    let inset = 0;
    let room = 0;
    if (viewport) {
      const layout = document.documentElement.clientHeight || window.innerHeight || 0;
      const covered = layout - viewport.height;
      if (covered > KEYBOARD_MIN_PX) {
        inset = Math.max(0, layout - (viewport.offsetTop + viewport.height));
        room = viewport.height;
      }
    }
    if (inset || room) {
      el.style.setProperty("--sheet-keyboard", `${Math.round(inset)}px`);
      el.style.setProperty("--sheet-room", `${Math.round(room)}px`);
    } else {
      el.style.removeProperty("--sheet-keyboard");
      el.style.removeProperty("--sheet-room");
    }
    const typing = Boolean(document.activeElement?.matches?.(TEXT_FIELD)) && el.contains(document.activeElement);
    el.toggleAttribute("data-sheet-typing", typing);
    const keyboard = Boolean(inset || room) || document.body.classList.contains("keyboard-open");
    el.toggleAttribute("data-sheet-keyboard", keyboard);
    if (typing && keyboard) window.requestAnimationFrame(() => keepField(record));
  }

  // The field being typed in stays in sight inside the sheet: WebKit placed it
  // for the height before the keyboard, and at the foot of a long list it
  // would leave the sheet while that glides to the height after it.
  function keepField(record) {
    const field = document.activeElement;
    if (current !== record || record.leaving || !record.el.hasAttribute("data-sheet-typing") || !record.el.contains(field)) return;
    field.scrollIntoView?.({ block: "nearest" });
  }

  // When what the sheet holds changes (a list filtered, a module's own
  // second level), its height glides to the new one instead of jumping.
  function glideHeight(record) {
    if (current !== record || record.leaving || record.gliding) return;
    fitTall(record.el);
    const height = record.el.getBoundingClientRect().height;
    const before = record.height;
    record.height = height;
    // Let the entrance absorb late text and site icons. Animating the
    // old height here feeds it right back into WebKit's resize delivery.
    if (performance.now() < record.risingUntil) return;
    if (!before || Math.abs(height - before) < 2 || reducedMotion() || record.el.hasAttribute("data-sheet-dragging")) return;
    // A disclosure already supplies every intermediate height. Starting a
    // second animation at each resize would feed its first frame back into
    // WebKit's ResizeObserver before it can deliver the next one.
    if (record.el.querySelector("[data-disclosing]")) return;
    if (typeof record.el.animate !== "function") return;
    record.gliding = true;
    const animation = record.el.animate([{ height: `${before}px` }, { height: `${height}px` }],
      { duration: motionMs("state"), easing: App.motion?.ease?.("out") || "ease-out" });
    const done = () => {
      record.gliding = false;
      record.height = record.el.getBoundingClientRect().height;
    };
    animation.onfinish = done;
    animation.oncancel = done;
  }

  // ---- Turning to another level ------------------------------------------

  // `draw` replaces what the panel shows. On a sheet the old level slides
  // out to the left and the new one in from the right (`back`: the other
  // way), while the sheet's height glides from one to the other. A second
  // turn before the first has arrived takes over from it: what is on screen
  // goes on from where it stands, and only the newest turn tidies up.
  const turns = new WeakMap();

  function xOf(node) {
    return parseFloat(getComputedStyle(node).translate) || 0;
  }

  // Read before anything is redrawn. `x`, `opacity`: the level on screen;
  // `next`: where the level that comes in starts, when it is the one that
  // was just leaving; `height`: the sheet's height in this frame.
  function takeOver(element, back) {
    const height = element.getBoundingClientRect().height;
    const running = turns.get(element);
    const level = running?.levels.find(node => node.isConnected);
    if (!level) return { x: 0, opacity: 1, next: null, height, moving: false };
    const taken = { x: xOf(level), opacity: running.fades ? parseFloat(getComputedStyle(level).opacity) : 1,
      next: null, height, moving: true };
    if (running.back !== back && running.old.isConnected) {
      taken.next = { x: xOf(running.old), opacity: parseFloat(getComputedStyle(running.old).opacity) };
      running.done();
    }
    // Its frames would count as the height the new level needs.
    running.size?.cancel();
    return taken;
  }

  // The copy stands at the bottom like the sheet, so its words are only in
  // place with the height the sheet has on its way. And a finger that
  // already pulls the level moves nothing while the turn runs (movePage).
  function catchGhost(ghost, from) {
    if (!from.moving) return;
    ghost.style.height = `${from.height}px`;
    for (const child of ghost.children) child.style.removeProperty("translate");
  }

  function turn(element, draw, { back = false } = {}) {
    if (reducedMotion() || typeof element.animate !== "function") {
      draw();
      return;
    }
    // A dialog's sheet (modal-dialog.js) turns the same way: it has no
    // record here, and its ghost lies where it is (overlays.css).
    if (phone() && element.matches?.(DIALOG_SHEET) && !(current?.el === element)) {
      const from = takeOver(element, back);
      const height = from.height;
      const ghost = ghostOf(element);
      catchGhost(ghost, from);
      element.after(ghost);
      const scrolled = element.scrollTop;
      draw();
      element.scrollTop = 0;
      if (scrolled) ghost.scrollTop = scrolled;
      // A shorter level: the old one's top would stand over the backdrop
      // as the sheet shrinks, so it is cut off where the sheet ends.
      const drop = height - element.getBoundingClientRect().height;
      if (drop > 1) {
        ghost.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: `inset(${drop}px 0 0 0)` }],
          { duration: motionMs("sheet"), easing: App.motion?.ease?.("out") || "ease-out" });
      }
      slide({ el: element, grip: element.querySelector(":scope > .sheet-grip"), end: null }, ghost,
        { from, back, done: () => ghost.remove() });
      return;
    }
    if (!current || current.el !== element || current.leaving) {
      draw();
      return;
    }
    const from = takeOver(element, back);
    const ghost = ghostOf(element);
    catchGhost(ghost, from);
    element.after(ghost);
    ghost.style.setProperty("display", current.display || "block", "important");
    raise(ghost, null);
    const scrolled = element.scrollTop;
    draw();
    // A redraw can replace the grip. The observer restores it after this
    // task, too late to include its height in the destination of the slide.
    placeChrome(current);
    element.scrollTop = 0;
    if (scrolled) ghost.scrollTop = scrolled;
    slide(current, ghost, { from, back, done: () => { lower(ghost); ghost.remove(); } });
  }

  // The level a sheet turns away from: a still copy, out of reach.
  function ghostOf(element) {
    const ghost = element.cloneNode(true);
    ghost.querySelectorAll(":scope > .sheet-grip, :scope > .sheet-end").forEach(node => node.remove());
    ghost.setAttribute("data-sheet", "ghost");
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("data-i18n-skip", "");
    ghost.inert = true;
    for (const node of [ghost, ...ghost.querySelectorAll("[id], [name]")]) {
      node.removeAttribute("id");
      node.removeAttribute("name");
    }
    return ghost;
  }

  function slide(record, old, { from, back, done }) {
    const { el } = record;
    const ease = App.motion?.ease?.("out") || "ease-out";
    const duration = motionMs("sheet");
    const width = el.getBoundingClientRect().width || window.innerWidth;
    if (reducedMotion() || typeof el.animate !== "function") {
      done();
      return;
    }
    record.gliding = true;
    el.setAttribute("data-sheet-turning", "");
    const toHeight = el.getBoundingClientRect().height;
    const animations = [];
    const run = { old, back, done, levels: [], size: null, fades: Boolean(from.next) };
    turns.set(el, run);
    if (from.height && Math.abs(from.height - toHeight) > 1) {
      run.size = el.animate([{ height: `${from.height}px` }, { height: `${toHeight}px` }], { duration, easing: ease });
      animations.push(run.size);
    }
    const away = back ? width : -width;
    animations.push(old.animate([{ translate: `${from.x}px 0`, opacity: from.opacity }, { translate: `${away}px 0`, opacity: 0 }],
      { duration, easing: ease }));
    const start = { translate: `${from.next ? from.next.x : from.x - away}px 0` };
    if (from.next) start.opacity = from.next.opacity;
    for (const child of el.children) {
      if (child === record.grip || child === record.end) continue;
      run.levels.push(child);
      animations.push(child.animate([start, { translate: "0 0" }], { duration, easing: ease }));
    }
    Promise.all(animations.map(animation => animation.finished.catch(() => null))).then(() => {
      done();
      if (turns.get(el) !== run) return;
      turns.delete(el);
      el.removeAttribute("data-sheet-turning");
      record.gliding = false;
      record.height = el.getBoundingClientRect().height;
      edges(record);
    });
  }

  // The sheet that opened another in its place: it leaves sideways as the
  // ghost of the new one and then is put away for good.
  function turnAway(record) {
    record.leaving = true;
    record.down = true;
    unlisten(record);
    removeChrome(record);
    record.el.style.removeProperty("translate");
    record.el.setAttribute("data-sheet", "ghost");
    window.clearTimeout(record.timer);
  }

  function isolate(record) {
    if (record.unreached) return;
    record.unreached = { ariaHidden: record.el.getAttribute("aria-hidden"), inert: record.el.inert };
    record.el.inert = true;
    record.el.setAttribute("aria-hidden", "true");
  }

  function reachable(record) {
    const before = record.unreached;
    if (!before) return;
    record.unreached = null;
    if (before.ariaHidden === null) record.el.removeAttribute("aria-hidden");
    else record.el.setAttribute("aria-hidden", before.ariaHidden);
    record.el.inert = Boolean(before.inert);
  }

  // ---- Out ------------------------------------------------------------

  // The page comes back at once (focus, screen reader); the sheet's way
  // down follows in goDown().
  function letGo(record) {
    record.leaving = true;
    releaseInert(record);
    unlisten(record);
    const { el } = record;
    const inside = el.contains(document.activeElement);
    if (inside) record.refocus = true;
    // The owner sets hidden or removes its open class in this same task.
    // Safari would stop drawing it before the first frame of the exit.
    el.style.setProperty("display", record.display || "block", "important");
    isolate(record);
    el.setAttribute("data-sheet", "out");
    el.style.removeProperty("translate");
    // Out from where the finger left them (the transition starts at the
    // last drawn value). A sheet turning to another level takes it back.
    record.scrim?.setAttribute("data-state", "out");
    record.scrim?.removeAttribute("data-dragging");
    record.scrim?.style.removeProperty("opacity");
  }

  function goDown(record) {
    record.down = true;
    const wait = reducedMotion() ? motionMs("state") : motionMs("sheet-out");
    window.clearTimeout(record.timer);
    record.timer = window.setTimeout(() => finish(record), wait + 40);
  }

  // A sheet whose module opened it again on its way down.
  function revive(record) {
    window.clearTimeout(record.timer);
    reachable(record);
    record.remove = null;
    record.el.style.removeProperty("display");
    record.leaving = false;
    record.down = false;
    record.el.setAttribute("data-sheet", "in");
    record.scrim?.setAttribute("data-state", "in");
    placeChrome(record);
    takeFocus(record);
    makeInert(record);
    listen(record);
    fitKeyboard(record);
  }

  function finish(record) {
    window.clearTimeout(record.timer);
    if (sheets.get(record.el) !== record) return;
    sheets.delete(record.el);
    if (current === record) current = null;
    const { el } = record;
    releaseInert(record);
    reachable(record);
    unlisten(record);
    removeChrome(record);
    // Back to the module's own (closed) look in one step: its popover
    // transitions would otherwise draw it once more where it stands on a
    // desktop.
    el.style.setProperty("transition", "none", "important");
    lower(el);
    if (record.addedPopover || el.__sheetPopover) {
      el.removeAttribute("popover");
      delete el.__sheetPopover;
    }
    if (record.addedTabindex) el.removeAttribute("tabindex");
    for (const name of ["data-sheet", "data-sheet-up", "data-sheet-down", "data-sheet-tall", "data-sheet-typing", "data-sheet-keyboard",
      "data-sheet-turning", "data-sheet-dragging"]) el.removeAttribute(name);
    for (const property of ["translate", "display", "--sheet-keyboard", "--sheet-room"]) el.style.removeProperty(property);
    if (el.isConnected) void getComputedStyle(el).display;
    el.style.removeProperty("transition");
    if (record.scrim) {
      lower(record.scrim);
      record.scrim.remove();
      record.scrim = null;
    }
    record.remove?.();
    // Focus that was in the sheet goes back to its control, unless the
    // module or a dialog has already put it somewhere.
    const active = document.activeElement;
    if (record.refocus && (!active || active === document.body || el.contains(active))) {
      const trigger = triggers.get(el);
      if (trigger?.isConnected && !trigger.closest("[inert]")) trigger.focus({ preventScroll: true });
    }
  }

  function requestClose(record, reason) {
    const { el } = record;
    if (!openSet.has(el)) return;
    // Closed by the sheet itself (scrim, grip, finger): focus goes back
    // to the control, as after Escape.
    record.refocus = true;
    closed(el);
    try {
      registry.get(el)?.close?.({ reason, focus: true });
    } catch (error) {
      console.error("Closing a popover failed:", error);
    }
  }

  // Wider than a phone now (turned sideways, a window pulled wide): the
  // sheet would stand where the module put it for a desktop. It closes.
  PHONE?.addEventListener?.("change", () => {
    if (!phone() && current && !current.leaving) requestClose(current, "resize");
  });

  // ---- Hand and keys ----------------------------------------------------

  function scrollersBetween(target, sheetEl) {
    const list = [];
    for (let node = target; node && node !== sheetEl.parentNode; node = node.parentElement) {
      if (node.nodeType !== 1) continue;
      if (node.scrollHeight > node.clientHeight + 1) {
        const overflow = getComputedStyle(node).overflowY;
        if (overflow === "auto" || overflow === "scroll") list.push(node);
      }
      if (node === sheetEl) break;
    }
    return list;
  }

  // Use one axis decision for paging and dismissal. A nested carousel,
  // selected text and links all keep their own gestures. Only move the
  // page, leaving the grip and arrows under the finger.
  function sheetPage(surface, target) {
    const page = target.closest?.("[data-sheet-page]");
    if (!page || target.closest("a, button, [data-own-swipe]") || surface.hasAttribute("data-sheet-turning")
      || window.getSelection?.()?.isCollapsed === false) return null;
    return {
      page, width: surface.clientWidth,
      prev: surface.querySelector('[data-step="prev"]'),
      next: surface.querySelector('[data-step="next"]'),
    };
  }

  function movePage(swipe, dx) {
    const step = dx < 0 ? swipe.next : swipe.prev;
    swipe.step = step && !step.disabled ? step : null;
    swipe.distance = Math.abs(dx);
    // At the ends the paper resists. Otherwise a short pull already
    // previews the direction of the turn, without revealing a blank page.
    const limit = swipe.width * (swipe.step ? 0.22 : 0.055);
    const x = Math.sign(dx) * limit * swipe.distance / (limit + swipe.distance);
    swipe.page.style.translate = x + "px";
  }

  function releasePage(swipe, duration, cancelled) {
    const { page, step, distance, width } = swipe;
    if (!page.isConnected) return;
    if (!cancelled && step?.isConnected && (distance > width * 0.19
      || (distance > 24 && distance > duration * 0.5))) {
      // turn() takes its still copy at the position where the hand let go.
      step.click();
      if (!page.isConnected) return;
    }
    const from = page.style.translate;
    page.style.removeProperty("translate");
    if (!reducedMotion() && from) page.animate?.([{ translate: from }, { translate: "0px" }],
      { duration: motionMs("release"), easing: App.motion?.ease?.("out") || "ease-out" });
  }

  function sheetOffset(translate, height) {
    const y = translate?.split(" ")[1] || "0";
    return (parseFloat(y) || 0) * (y.endsWith("%") ? height / 100 : 1);
  }

  // The hand on a sheet, for popover sheets and dialog sheets alike
  // (modal-dialog.js): the grip or the head pulls always, the content only
  // when it stands at its top and the finger goes down. The surface follows
  // 1:1 and the dim lightens with it; let go past 30 % of its height or
  // faster than 0.5 px/ms down and it closes, else (or flicked back up) it
  // glides back. Up it gives a few pixels and no more. Nothing in the sheet
  // that could scroll the way the finger goes: the page behind does not get
  // the gesture either (iOS would scroll it).
  //
  //   const stop = App.popover.pull(surface, {
  //     dim: fraction => ...,         0 (as open) .. 1 (gone); null: let go
  //     dismiss: () => closed?,       true when it closed
  //     enabled: () => boolean });
  function pull(surface, { dim = null, backdrop = null, dismiss, enabled = () => true } = {}) {
    let gesture = null;

    function begin(x, y, time, target) {
      if (!enabled()) return null;
      const pace = App.motion.finger();
      pace.add(y, time);
      return {
        x, startY: y, target, since: time, pace,
        head: Boolean(target.closest?.(GRIP_SELECTOR)),
        field: Boolean(target.closest?.(TEXT_FIELD)),
        scrollers: scrollersBetween(target, surface),
        height: surface.getBoundingClientRect().height || 1,
        decided: false, active: false, offset: 0,
      };
    }

    // true: the gesture is the sheet's (the caller stops the browser's own).
    function moveTo(x, y, time) {
      const dy = y - gesture.startY;
      const dx = x - gesture.x;
      if (!gesture.decided) {
        if (!dy && !dx) return false;
        gesture.decided = true;
        const vertical = Math.abs(dy) >= Math.abs(dx);
        if (!vertical && !gesture.field && !gesture.head) gesture.page = sheetPage(surface, gesture.target);
        const atTop = gesture.scrollers.every(node => node.scrollTop <= 0);
        gesture.active = vertical && (gesture.head || (dy > 0 && atTop && !gesture.field));
        gesture.blocks = vertical && !gesture.active && !gesture.scrollers.some(node =>
          dy > 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight - 1);
        if (gesture.active) {
          // Catch a rising or returning sheet where the finger meets it.
          gesture.origin = sheetOffset(getComputedStyle(surface).translate, gesture.height);
          surface.setAttribute("data-sheet-dragging", "");
        }
      }
      if (gesture.page) {
        movePage(gesture.page, dx);
        return true;
      }
      if (!gesture.active) return Boolean(gesture.blocks);
      gesture.pace.add(y, time);
      const distance = gesture.origin + dy;
      const offset = distance >= 0 ? Math.min(distance, gesture.height) : -Math.min(10, Math.sqrt(-distance) * 1.5);
      gesture.offset = offset;
      // important: the hand moves it with "reduce motion" too (overlays.css
      // stops every journey there, not direct manipulation).
      surface.style.setProperty("translate", `0 ${offset}px`, "important");
      dim?.(Math.min(1, Math.max(0, offset) / gesture.height));
      return true;
    }

    function release(time, cancelled = false) {
      const done = gesture;
      gesture = null;
      if (done?.page) {
        releasePage(done.page, time - done.since, cancelled || !enabled());
        return;
      }
      if (!done?.active) return;
      // A last move and touchend can share one frame. Commit its position
      // with transitions still disabled, including the scrim's opacity.
      void getComputedStyle(surface).translate;
      surface.removeAttribute("data-sheet-dragging");
      const speed = done.pace.speed(time);
      const close = !cancelled && (speed > 0.5 ? done.offset > 0 : speed > -0.5 && done.offset > done.height * 0.3);
      const dismissed = close && dismiss?.();
      if (dismissed) haptic("light");
      else {
        surface.style.removeProperty("translate");
        dim?.(null);
      }
      if (reducedMotion()) return;

      // Retarget the CSS transition itself. A separate animation would
      // keep moving under the next finger and compete with the return.
      const animations = surface.getAnimations?.() || [];
      const native = document.documentElement.classList.contains("native-app");
      let end = dismissed ? done.height : 0;
      if (native && dismissed) {
        // A floating iPhone sheet must also clear the gap under it. Read
        // the actual CSS destination, including that extra travel.
        const slide = animations.find(animation => animation.transitionProperty === "translate");
        end = sheetOffset(slide?.effect?.getKeyframes?.().at(-1)?.translate, done.height) || end;
      }
      const left = Math.max(1, Math.abs(end - done.offset));
      const duration = dismissed
        ? Math.round(Math.max(motionMs("press") / 2, Math.min(
          motionMs("sheet-out") * Math.sqrt(left / done.height),
          speed > 0 ? 1.6 * left / speed : Infinity)))
        : motionMs("release");
      // The first tangent of the curve continues the finger's speed.
      const toward = native ? Math.sign(end - done.offset) * speed : speed;
      const slope = Math.min(1, 0.3 * Math.max(0, toward) * duration / left);
      const easing = dismissed || native ? `cubic-bezier(0.3, ${slope}, 0.65, 1)` : App.motion?.ease?.("out") || "ease-out";
      // A dialog's scrim is its ::before, which only the subtree lists.
      const dimming = (backdrop?.getAnimations?.({ subtree: true }) || [])
        .filter(animation => (animation.effect?.target ?? backdrop) === backdrop);
      for (const animation of [...animations, ...dimming]) {
        if (["translate", "opacity", "display", "overlay"].includes(animation.transitionProperty)) {
          animation.effect?.updateTiming?.({ duration, easing });
        }
      }
    }

    const onTouchStart = event => {
      if (event.touches.length !== 1) { release(event.timeStamp, true); return; }
      const touch = event.touches[0];
      gesture = begin(touch.clientX, touch.clientY, event.timeStamp, event.target);
    };
    const onTouchMove = event => {
      if (!gesture || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (moveTo(touch.clientX, touch.clientY, event.timeStamp) && event.cancelable) event.preventDefault();
    };
    const onTouchEnd = event => {
      if (gesture) release(event.timeStamp, event.type === "touchcancel");
    };
    // A mouse can pull the grip too (a narrow desktop window, tests).
    const onPointerDown = event => {
      if (event.pointerType === "touch" || event.button !== 0 || !event.target.closest?.(GRIP_SELECTOR)) return;
      gesture = begin(event.clientX, event.clientY, event.timeStamp, event.target);
      if (!gesture) return;
      let moved = false;
      const move = moveEvent => {
        if (gesture && moveTo(moveEvent.clientX, moveEvent.clientY, moveEvent.timeStamp)) moved = true;
      };
      const up = upEvent => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        if (!moved) { gesture = null; return; }
        // Only a click dispatched with this release belongs to the pull.
        // Cancellation or releasing outside the window can leave no click.
        const cancelled = upEvent.type === "pointercancel";
        if (!cancelled) {
          const swallow = click => { click.stopPropagation(); click.preventDefault(); };
          window.addEventListener("click", swallow, { capture: true, once: true });
          window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        }
        release(upEvent.timeStamp, cancelled);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    const touchMoveOptions = { passive: false };
    surface.addEventListener("touchstart", onTouchStart, { passive: true });
    surface.addEventListener("touchmove", onTouchMove, touchMoveOptions);
    surface.addEventListener("touchend", onTouchEnd, { passive: true });
    surface.addEventListener("touchcancel", onTouchEnd, { passive: true });
    surface.addEventListener("pointerdown", onPointerDown);
    return () => {
      gesture = null;
      surface.removeEventListener("touchstart", onTouchStart, { passive: true });
      surface.removeEventListener("touchmove", onTouchMove, touchMoveOptions);
      surface.removeEventListener("touchend", onTouchEnd, { passive: true });
      surface.removeEventListener("touchcancel", onTouchEnd, { passive: true });
      surface.removeEventListener("pointerdown", onPointerDown);
    };
  }

  // A choice and a switch are felt (the iPhone app's haptics, native-bridge.js).
  function onSheetClick(event) {
    const item = event.target.closest?.(`${TOGGLE}, ${CHOICE}`);
    if (!item || !current?.el.contains(item) || item.matches(LEADS_ON)) return;
    if (item.matches(":disabled, [aria-disabled='true']")) return;
    if (item.matches(TOGGLE)) haptic("light");
    else if (item.getAttribute("aria-selected") !== "true" && item.getAttribute("aria-checked") !== "true"
      && item.getAttribute("aria-pressed") !== "true") haptic("selection");
  }

  // Tab stays in the sheet: what lies behind it is inert anyway.
  function onSheetKey(event) {
    if (event.key !== "Tab" || !current || current.leaving) return;
    const { el } = current;
    if (!el.contains(document.activeElement) && document.activeElement !== el) return;
    const items = Array.from(el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="menuitem"], [role="option"]'))
      .filter(node => !node.disabled && !node.closest("[hidden], [inert]") && node.getClientRects().length > 0
        && node !== current.grip);
    event.preventDefault();
    event.stopPropagation();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    focusItem(el, items, next);
  }

  function sheet() {
    return current && !current.leaving ? current.el : null;
  }

  App.popover = { register, unregister, opened, closed, isOpen, anyOpen, closeAll, menuKeys, focusItem, leave, aim,
    triggerOf, recentTrigger, turn, sheet, pull, phone, fitTall };
})();
