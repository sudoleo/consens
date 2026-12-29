// =====================================================================
// native-list-swipe.js
// The iPhone app's History: a chat's row pulled to the left shows Pin, Delete
// and Settle beside it; pulled far to the left and let go, it does the one
// marked `full` (Settle). All are the row's own menu actions (firebase.js,
// App.chatRow). A project has only Settle (App.projectRows), with the
// same Undo as its menu. In a browser the
// same finger closes the drawer (app-init.js), and nothing here runs.
//
// Exports App.nativeListSwipe { takes(target), close() }. app-init.js asks
// takes(): a finger on the list never moves the drawer, also where nothing
// can be pulled out.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;
  const SLOP = 10;
  const GAP = 8, SLOT = 44 + GAP;
  const ROW = "#bookmarksContainer :is(.bookmark[data-id], .project-row[data-project])";
  const BUSY = ".is-renaming, .is-pending, .is-deleting, .is-draft, .is-undo-pending";
  let drag = null;
  let open = null;

  function rowOf(target) {
    if (!root.classList.contains("native-tabs-ready") || App.chatSelect?.active?.()) return null;
    const row = target?.closest?.(ROW);
    return row && row.dataset.swipe !== "out" && !row.matches(BUSY) && !target.closest("input") ? row : null;
  }

  // Straight on the row, not as a custom property: that would be handed down
  // to everything in it, in every frame.
  function put(view, state) {
    view.frame = 0;
    view.shown = view.offset;
    if (view.row.dataset.swipe !== state) view.row.dataset.swipe = state;
    view.row.style.translate = `${view.offset.toFixed(2)}px`;
    if (!view.full) return;
    // Keep the distance beyond either end. Clamping before WebKit
    // interpolates it would put the ring ahead of a row caught mid-return.
    view.tray.toggleAttribute("data-armed", view.armed);
    const pull = state === "out" && !view.armed ? 0 : (-view.offset - view.width) / (view.reach - view.width);
    // Until the tray has come into view only the row moves.
    if (pull === view.pull || (pull <= 0 && view.pull <= 0)) return;
    view.pull = pull;
    view.tray.style.setProperty("--swipe-pull", String(pull));
  }

  function follow(offset) {
    const view = open;
    view.offset = offset;
    view.frame ||= requestAnimationFrame(() => { if (view === open) put(view, "drag"); });
  }

  // The last sample decides where to go. CSS starts at the last painted
  // position, which can still be a frame behind it.
  function glide(view, offset, speed = 0, state = "rest") {
    const way = offset - view.shown;
    if (view.frame) cancelAnimationFrame(view.frame);
    const width = state === "out" ? view.rowWidth : view.width;
    const { duration, easing } = App.motion.reduced() || Math.abs(way) < 1 ? { duration: 0, easing: "" }
      : App.motion.carry(Math.abs(way), Math.max(1, width), Math.sign(way) * speed, "state");
    view.offset = offset;
    view.row.style.transitionDuration = `${duration}ms`;
    view.row.style.transitionTimingFunction = easing;
    put(view, state);
    return duration;
  }

  // WebKit can start the transition several frames after pointerup.
  // A removed row or a hidden drawer may never send the event.
  function afterGlide(view, ms, done) {
    if (!ms) return done();
    const finish = event => {
      if (event && (event.target !== view.row || event.propertyName !== "translate")) return;
      view.row.removeEventListener("transitionend", finish);
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(finish, ms + 100);
    view.row.addEventListener("transitionend", finish);
  }

  function arm(view, distance) {
    if (!view.full) return;
    const armed = distance > view.reach;
    view.armed = armed;
    // A trembling thumb should only tick once. The action itself still
    // requires the full distance at release.
    if (armed !== view.ticked && (armed || distance < view.reach - SLOP)) {
      view.ticked = armed;
      App.haptic?.("light");
    }
  }

  function clear(view) {
    view.tray.remove();
    delete view.row.dataset.swipe;
    view.row.style.removeProperty("translate");
    view.row.style.removeProperty("transition-duration");
    view.row.style.removeProperty("transition-timing-function");
  }

  function close({ now = false, speed = 0 } = {}) {
    if (!open) return;
    const view = open;
    if (drag?.row === view.row) drag = null;
    const ms = glide(view, 0, speed);
    open = null;
    // The same row can be pulled again before it has settled.
    afterGlide(view, now ? 0 : ms, () => { if (view.tray.parentElement === view.row) clear(view); });
  }

  // Out at the left edge with its tray, then the list closes over it. Leaving
  // History meanwhile changes nothing: it was let go.
  function leave(view, speed, run = view.full.run) {
    open = null;
    // At full pull only the first slot is visible. End when its edge
    // leaves the screen, so the next chat can move up without a pause.
    const edge = view.right + (view.armed ? SLOT : view.width - GAP);
    const ms = glide(view, -edge, speed, "out");
    const done = () => {
      // sidebarGlide measures the neighbours before the row is removed.
      // Keep the layout intact until that measurement.
      try { run(); } finally { clear(view); }
    };
    afterGlide(view, ms, done);
  }

  function show(row) {
    const actions = row.dataset.project && App.projectRows?.isRow(row)
      ? App.projectRows.swipe(row)
      : App.chatRow?.actions(row.dataset.id, row.querySelector(":scope > .bookmark-menu-button")) || [];
    if (!actions.length) return false;
    // Measure the existing row before writing anything. Reading the new
    // tray's width here forces layout on the first frame of the swipe.
    const bounds = row.getBoundingClientRect();
    const from = restingPosition(row);
    const width = actions.length * SLOT + GAP;
    const tray = document.createElement("div");
    tray.className = "bookmark-swipe";
    tray.style.setProperty("--swipe-slot", `${SLOT}px`);
    tray.style.setProperty("--swipe-gap", `${GAP}px`);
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
        if (open?.tray !== tray) return;
        // Closing the tray before removing the row would put the title
        // back under the user's finger for one frame.
        if (full || leaves) { leave(open, 0, run); return; }
        // Pin moves the row between groups. Measure it with the tray still
        // open so the vertical and horizontal journeys start together.
        if (action === "pin" && App.sidebarGlide) App.sidebarGlide.run(run, { lifted: [row], rows: true });
        else run();
        close();
      });
      tray.append(button);
    }
    row.querySelector(":scope > .bookmark-swipe")?.remove();
    row.append(tray);
    open = { row, tray, width, rowWidth: bounds.width, right: bounds.right - from,
      full: actions.find(action => action.full), armed: false, ticked: false, pull: 0,
      offset: from, shown: from, reach: Math.max(width + 40, bounds.width * 0.55) };
    return true;
  }

  function restingPosition(row) {
    return row.dataset.swipe === "rest" ? parseFloat(getComputedStyle(row).translate) || 0 : 0;
  }

  // The click that may follow the lifted finger, never one of the next touch.
  let letGo = null;
  function swallowClick() {
    letGo?.();
    const swallow = event => { event.preventDefault(); event.stopPropagation(); letGo?.(); };
    const timer = setTimeout(() => letGo?.(), 400);
    letGo = () => {
      letGo = null;
      clearTimeout(timer);
      window.removeEventListener("click", swallow, true);
    };
    window.addEventListener("click", swallow, true);
  }

  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return;
    letGo?.();
    drag = null;
    const row = event.pointerType === "touch" ? rowOf(event.target) : null;
    // Anywhere else a touch only puts the open row back: it opens no chat.
    const shut = Boolean(open) && open.row !== row;
    if (shut) close();
    if (!row || event.target.closest(".bookmark-swipe")) return;
    const pace = App.motion.finger();
    pace.add(event.clientX, event.timeStamp);
    drag = { id: event.pointerId, row, x: event.clientX, y: event.clientY, from: open ? open.offset : 0,
      moving: false, shut: shut || Boolean(open), pace };
  }, true);

  document.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moving) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      // Up and down is the list's scroll; to the right there is nothing to show.
      if (Math.abs(dy) >= Math.abs(dx) || (dx > 0 && !drag.from)) {
        if (drag.from) close();
        drag = null;
        return;
      }
      // Pick up a settling row where it is visible. Interrupt its transition
      // only with the first painted replacement, never on a vertical scroll.
      if (open) open.shown = restingPosition(open.row);
      else if (!show(drag.row)) { drag = null; return; }
      drag.from = open.shown;
      drag.moving = true;
      drag.start = dx > 0 ? SLOP : -SLOP;
      try { drag.row.setPointerCapture(drag.id); } catch (_) { /* captured by the browser */ }
    }
    drag.pace.add(event.clientX, event.timeStamp);
    const pulled = Math.min(0, drag.from + dx - drag.start);
    const past = -pulled - open.width;
    if (past <= 0 || open.full) {
      arm(open, -pulled);
      follow(pulled);
      return;
    }
    // Nothing waits behind the buttons: the row gives less and less.
    follow(-open.width - open.rowWidth * (1 - 1 / (past * 0.5 / open.rowWidth + 1)));
  }, { capture: true, passive: true });

  // iOS decides anew all the way whether a finger scrolls: a thumb's arc would
  // take the row from it and scroll the list instead.
  function holdList() {
    if (!root.classList.contains("native-tabs")) return;
    document.getElementById("bookmarksContainer")?.addEventListener("touchmove", event => {
      if (drag?.moving && event.cancelable) event.preventDefault();
    }, { passive: false });
  }

  function release(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const ended = drag;
    drag = null;
    if (!ended.moving) {
      // A tap with a row pulled out puts it back and does nothing else.
      if (ended.shut && event.type === "pointerup") { swallowClick(); close(); }
      return;
    }
    if (!open) return;
    swallowClick();
    const speed = ended.pace.speed(event.timeStamp);
    const flick = Math.abs(speed) > 0.3 ? Math.sign(speed) : 0;
    const lifted = event.type === "pointerup";
    if (lifted && open.armed && flick <= 0) { leave(open, speed); return; }
    // Lifting a finger is not another crossing in the opposite direction.
    const ticked = open.ticked;
    open.armed = open.ticked = false;
    const stays = lifted && (flick ? flick < 0 : -open.offset > open.width / 2);
    if (!stays) { close({ speed }); return; }
    glide(open, -open.width, speed);
    if (!ended.from && !ticked) App.haptic?.("light");
  }
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  // The list scrolls away under it, or History makes way for another view.
  document.addEventListener("scroll", event => {
    if (open && !drag?.moving && event.target.contains?.(open.row)) close();
  }, { capture: true, passive: true });
  function watchDrawer() {
    holdList();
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
