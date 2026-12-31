// =====================================================================
// page-state.js
// App.pageState: what a part of the page tells <html> and <body>, as classes.
//
// CSS could look it up itself (html:has(dialog:modal), body:has(.sidebar
// .collapsed)). But a root that asks with :has() is asked again after every
// change below it, and all it styles with it: a letter typed or a word
// arriving in an answer recalculated the whole chat. So <html> and <body> are
// not asked with :has() (tests/js/css-has.test.mjs), and this module mirrors
// the few states they need. The part's own state stays the only truth: a class here
// is worked out from it each time, never switched on by one and forgotten
// by another.
//
// Observers run before the next frame, so a mirrored class and its part are
// painted together. Code that measures in the same task calls sync() first.
// =====================================================================

(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;

  // [part, its state, who carries the class, the class]
  const MIRRORS = [
    ["#appSidebar", ":not(.collapsed)", "body", "is-sidebar-open"],
    ["#appSidebar", ".collapsed", "body", "is-sidebar-collapsed"],
    ["#appSidebar", ".active", "body", "is-sidebar-over"],
    ["#appSidebar", ".is-dragging", "body", "is-sidebar-dragged"],
    ["#watchDashboard", ".is-empty", "body", "is-watch-page-empty"],
    ["body", ".is-hero:not(.keyboard-open, .is-watch-view)", "html", "is-start-at-rest"],
    ["body", ".dark-mode", "html", "is-dark"],
  ];
  // Layers, wherever they stand in the page. `is-held` is the one scroll
  // lock (foundation.css).
  const HOLDS = "dialog:modal, #appSidebar.active, body.agent-sidebar-sheet, .claim-sheet-backdrop:not([hidden]), "
    + "[data-popover][data-sheet=\"in\"], .memory-edit-backdrop:not([hidden]), .agent-google-overlay:not([hidden])";
  const LAYERS = [
    [`:is(${HOLDS})`, "html", "is-held"],
    ["dialog.modal:is(:modal)", "html", "is-dimmed"],
    ["dialog[open]", "body", "has-dialog"],
    ["body > #claimPopover.is-sheet[data-sheet=\"in\"]", "body", "has-claim-sheet"],
  ];
  // Where a finger or key writes with the app's own way to close the keyboard.
  const WRITES = "#questionInput, .watch-page .wc :is(input, textarea)";
  const BACKDROPS = ".claim-sheet-backdrop, .memory-edit-backdrop, .agent-google-overlay";

  const parts = new Map();
  const carrier = name => (name === "html" ? root : document.body);
  // Writes only a change: a class set anew restyles all below it.
  function put(name, cls, on) {
    const element = carrier(name);
    if (element && element.classList.contains(cls) !== on) element.classList.toggle(cls, on);
  }

  function part(selector) {
    let node = parts.get(selector);
    if (!node?.isConnected) {
      node = selector === "body" ? document.body : document.getElementById(selector.slice(1));
      if (!node) return null;
      parts.set(selector, node);
      classes.observe(node, { attributes: true, attributeFilter: ["class"] });
    }
    return node;
  }

  function syncParts() {
    for (const [selector, state, on, cls] of MIRRORS) put(on, cls, Boolean(part(selector)?.matches(state)));
  }

  // An engine that does not know :modal finds no such layer, as its CSS would.
  function find(selector) {
    try { return document.querySelector(selector); } catch (_) { return null; }
  }

  // Only these two class changes can affect HOLDS. Reading a long thread
  // changes several other body classes as the header and scroll target move.
  const sidebarHolds = () => Boolean(part("#appSidebar")?.classList.contains("active")
    || document.body?.classList.contains("agent-sidebar-sheet"));
  let heldBySidebar = false;
  let removals = null, layersInUse = [];
  function syncLayers() {
    if (!window.document?.body) return;
    heldBySidebar = sidebarHolds();
    layersInUse = [];
    for (const [selector, on, cls] of LAYERS) {
      const node = find(selector);
      if (node) layersInUse.push({ node, parent: node.parentElement });
      put(on, cls, Boolean(node));
    }
    // History stays open while its rows and the chat behind it change.
    // Only losing an actual match can undo any of the mirrored states.
    if (layersInUse.length && !removals) {
      removals = new MutationObserver(() => {
        if (layersInUse.some(({ node, parent }) => !node.isConnected || node.parentElement !== parent)) syncLayers();
      });
      removals.observe(document.body, { subtree: true, childList: true });
    } else if (!layersInUse.length && removals) {
      removals.disconnect();
      removals = null;
    }
  }

  function sync() {
    syncParts();
    syncLayers();
  }

  const classes = new MutationObserver(() => {
    syncParts();
    if (heldBySidebar !== sidebarHolds()) syncLayers();
  });
  const layers = new MutationObserver(records => {
    if (records.some(record => record.attributeName !== "hidden" || record.target.matches(BACKDROPS))) syncLayers();
  });
  layers.observe(root, { subtree: true, attributes: true, attributeFilter: ["open", "data-sheet", "hidden"] });

  // A dialog can open by itself. After typing, a browser may also treat
  // focus moved by script after a tap as keyboard focus. Keep focus in place
  // and let the next navigation key bring back its ring before focus moves.
  const pointer = () => root.toggleAttribute("data-by-pointer", true);
  pointer();
  window.addEventListener("pointerdown", pointer, { capture: true, passive: true });
  window.addEventListener("keydown", event => {
    if (event.isComposing || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    if (event.key !== "Tab" && event.key !== "Escape" && event.target?.matches?.("input, textarea, [contenteditable]")) return; // i18n-ignore
    root.removeAttribute("data-by-pointer");
  }, true);

  // The answer that holds the keyboard's focus ring keeps its row in view
  // (components-watch.css). :has(:focus-visible) would search the whole
  // answer again after each word that arrives in it.
  let ringed = null;
  function focused(event) {
    const target = event.type === "focusin" && event.target.matches ? event.target : null;
    put("body", "is-writing", Boolean(target?.matches(WRITES)));
    const answer = target?.matches(":focus-visible") ? target.closest(".agent-answer") : null;
    // A focused element that is taken away says nothing: no focusout.
    taken.disconnect();
    const around = target?.closest(".agent-answer, .watch-page");
    if (around) taken.observe(around, { subtree: true, childList: true });
    if (answer === ringed) return;
    ringed?.classList.remove("has-key-focus");
    answer?.classList.add("has-key-focus");
    ringed = answer;
  }
  const taken = new MutationObserver(() => {
    if (!document.activeElement || document.activeElement === document.body) focused({ type: "focusout" });
  });
  document.addEventListener("focusin", focused);
  document.addEventListener("focusout", focused);
  // A key turns the ring on at what a click had focused, without an event.
  document.addEventListener("keydown", () => {
    if (ringed || !document.activeElement?.closest(".agent-answer")) return;
    requestAnimationFrame(() => {
      if (document.activeElement) focused({ type: "focusin", target: document.activeElement });
    });
  }, true);

  // The parts come while the page is still being read; the first paint can
  // fall before its end.
  const arriving = new MutationObserver(syncParts);
  arriving.observe(root, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => { arriving.disconnect(); sync(); }, { once: true });
  sync();

  App.pageState = { sync };
})();
