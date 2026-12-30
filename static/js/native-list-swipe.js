// =====================================================================
// native-list-swipe.js
// The iPhone app's History: a chat's row pulled to the left shows Pin, Delete
// and Settle beside it; pulled far to the left and let go, it does the one
// marked `full` (Settle). All are the row's own menu actions (firebase.js,
// App.chatRow). A project has only Settle (App.projectRows), with the
// same Undo as its menu. In a browser the
// same finger closes the drawer (app-init.js), and nothing here runs.
//
// The row is a scroller (native-navigation.css) and iOS moves it. Nothing
// here draws a frame: this module puts the buttons there once a row gives,
// says which places it may come to rest at (`data-armed`: only the exit),
// and does the action when the row has left.
//
// Exports App.nativeListSwipe { takes(target), close() }. app-init.js asks
// takes(): a finger on the list never moves the drawer, also where nothing
// can be pulled out.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;
  // The measures of the stylesheet, where the places to rest are made of them.
  const GAP = 8, SLOT = 44 + GAP;
  // A trembling thumb at the threshold ticks once.
  const SLACK = 10;
  const ROW = "#bookmarksContainer :is(.bookmark[data-id], .project-row[data-project])";
  let open = null;
  let touching = false;

  const rowOf = target => (root.classList.contains("native-tabs-ready") ? target?.closest?.(ROW) : null) || null;

  function slide(row, left) {
    row.scrollTo({ left, behavior: App.motion?.reduced?.() ? "instant" : "smooth" });
  }

  function forget(view) {
    view.tray.remove();
    delete view.row.dataset.swipe;
    delete view.row.dataset.armed;
    if (open === view) open = null;
  }

  // The tray goes with the scroll event that says the row is back.
  function close({ now = false } = {}) {
    if (!open || open.leaving) return;
    const view = open;
    disarm(view);
    if (now) {
      view.row.scrollLeft = 0;
      forget(view);
      return;
    }
    slide(view.row, 0);
    // A row that changes its place on the page on its way back (Pin, a list
    // drawn anew) may lose the slide, and with it the scroll event.
    clearTimeout(view.guard);
    view.guard = setTimeout(() => { if (open === view && !touching && !view.leaving) close({ now: true }); }, 600);
  }

  function show(row) {
    const actions = row.dataset.project && App.projectRows?.isRow(row)
      ? App.projectRows.swipe(row)
      : App.chatRow?.actions(row.dataset.id, row.querySelector(":scope > .bookmark-menu-button")) || [];
    if (!actions.length) return null;
    const tray = document.createElement("div");
    tray.className = "bookmark-swipe";
    const view = { row, tray, full: actions.find(action => action.full), armed: false, ticked: false, last: 0,
      width: actions.length * SLOT + 2 * GAP, leaving: null };
    // A chat that cannot be settled now has a button less.
    row.style.setProperty("--swipe-width", `${view.width}px`);
    for (const { action, label, path, run, full, leaves } of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.setAttribute("aria-label", App.t(label));
      // A first pull can beat the artwork. Use the same actions at the
      // same positions, with the menu's own icons for the whole gesture.
      button.innerHTML = App.nativeSwipeIcons?.get(action)
        ?? `<svg class="swipe-menu-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
      button.addEventListener("click", event => {
        event.stopPropagation();
        if (open !== view || view.leaving) return;
        if (full || leaves) { leave(view, run); return; }
        // Pin moves the row between groups. Measure it with the tray still
        // open so the vertical and horizontal journeys start together.
        if (action === "pin" && App.sidebarGlide) App.sidebarGlide.run(run, { lifted: [row], rows: true });
        else run();
        close();
      });
      tray.append(button);
    }
    const exit = document.createElement("i");
    exit.className = "swipe-exit";
    tray.append(exit);
    row.append(tray);
    row.dataset.swipe = "open";
    return view;
  }

  function reachOf(view) {
    return Math.max(view.width + 40, window.innerWidth * 0.55);
  }

  function disarm(view) {
    if (!view.armed) return;
    view.armed = false;
    delete view.row.dataset.armed;
  }

  // While armed the exit is the only place to rest, so that letting go there
  // is all it takes. A finger on its way back takes that away again.
  function arm(view, left) {
    if (!view.full || !touching || view.leaving) return;
    const reach = reachOf(view), back = left < view.last - 1;
    const far = left > reach;
    if (far && !back && !view.armed) {
      view.armed = true;
      view.row.dataset.armed = "";
    } else if (view.armed && (!far || back)) disarm(view);
    if (far !== view.ticked && (far || left < reach - SLACK)) {
      view.ticked = far;
      App.haptic?.("light");
    }
  }

  const exitOf = row => row.scrollWidth - row.clientWidth;

  // Far pulled only the first of its places still has a button in it.
  function offscreen(view, left) {
    return left >= view.row.clientWidth + (view.leaving ? view.width - GAP : SLOT);
  }

  // Tapped: with its three buttons, as it stands.
  function leave(view, run) {
    view.leaving = run;
    view.row.dataset.swipe = "tapped";
    slide(view.row, exitOf(view.row));
    // A hidden drawer or a row that leaves the page scrolls no more.
    view.guard = setTimeout(() => gone(view), 700);
  }

  function gone(view) {
    if (view.done) return;
    view.done = true;
    clearTimeout(view.guard);
    const { row } = view, run = view.leaving || view.full.run;
    // sidebarGlide leaves out the picture of a row that is "out". Until then
    // the row keeps its height: its neighbours are measured first.
    row.dataset.swipe = "out";
    row.style.visibility = "hidden";
    view.tray.remove();
    row.scrollLeft = 0;
    try { run(); } finally {
      forget(view);
      row.style.removeProperty("visibility");
    }
  }

  document.addEventListener("scroll", event => {
    const row = event.target;
    if (open && row !== open.row && row.contains?.(open.row)) { close(); return; }
    if (!row.matches?.(ROW)) return;
    const left = row.scrollLeft;
    let view = open?.row === row ? open : null;
    if (left <= 0.5) {
      if (view && !touching && !view.leaving) forget(view);
      return;
    }
    if (!view) {
      // Also after the finger has gone: a busy page hears of all of it late.
      close({ now: true });
      view = open = show(row);
      if (!view) return;
    }
    arm(view, left);
    view.last = left;
    if ((view.armed || view.leaving) && !touching && offscreen(view, left)) gone(view);
  }, { capture: true, passive: true });

  // The click that may follow the lifted finger, never one of the next touch.
  let quiet = false;
  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return;
    quiet = false;
    if (!open || open.leaving || event.target.closest(".bookmark-swipe")) return;
    // A touch elsewhere, or a tap on the row itself, only puts it back.
    quiet = true;
    if (rowOf(event.target) !== open.row) close();
  }, true);
  // Nor does it take the focus, which would mark the row under it.
  document.addEventListener("mousedown", event => {
    if (quiet) event.preventDefault();
  }, true);
  window.addEventListener("click", event => {
    if (!quiet || event.target.closest?.(".bookmark-swipe")) return;
    quiet = false;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, true);

  // A native scroll takes the pointer away. The touch goes on to its end.
  document.addEventListener("touchstart", event => {
    touching = true;
    // Caught on its way back, it may stay open.
    if (open && !open.leaving && open.row.contains(event.target)) clearTimeout(open.guard);
  }, { capture: true, passive: true });
  document.addEventListener("touchend", event => {
    if (event.touches.length) return;
    touching = false;
    if (open && open.row.scrollLeft <= 0.5) forget(open);
  }, { capture: true, passive: true });
  // A call, the notification centre: nobody let go.
  document.addEventListener("touchcancel", event => {
    if (event.touches.length) return;
    touching = false;
    close();
  }, { capture: true, passive: true });

  // Which rows a finger can reach (native-navigation.css). A row on its way
  // in gets there before it is seen.
  function watchRows() {
    const list = document.getElementById("bookmarksContainer");
    if (!list || !root.classList.contains("native-tabs") || !window.IntersectionObserver) return;
    const near = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting !== target.hasAttribute("data-pulls") && target !== open?.row) target.toggleAttribute("data-pulls", isIntersecting);
      }
    }, { root: list.closest(".sidebar-content"), rootMargin: "240px 0px" });
    const watch = nodes => { for (const node of nodes) if (node.matches?.(ROW)) near.observe(node); };
    watch(list.children);
    new MutationObserver(records => { for (const record of records) watch(record.addedNodes); }).observe(list, { childList: true });
  }

  function watchDrawer() {
    watchRows();
    const drawer = document.getElementById("appSidebar");
    if (drawer) new MutationObserver(() => {
      if (open && !drawer.classList.contains("active")) close({ now: true });
    }).observe(drawer, { attributes: true, attributeFilter: ["class"] });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchDrawer, { once: true });
  else watchDrawer();

  App.nativeListSwipe = Object.freeze({
    takes: target => root.classList.contains("native-tabs-ready") && Boolean(target?.closest?.("#bookmarksContainer")),
    close,
  });
})();
