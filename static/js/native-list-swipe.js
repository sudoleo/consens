// =====================================================================
// native-list-swipe.js
// The iPhone app's History: a chat's row pulled to the left shows Pin, Delete
// and Settle beside it; pulled far to the left and let go, it does the one
// marked `full` (Settle). All are the row's own menu actions (firebase.js,
// App.chatRow), with the same Undo or question behind them. In a browser the
// same finger closes the drawer (app-init.js), and nothing here runs.
//
// Exports App.nativeListSwipe { takes(target), close() }. app-init.js asks
// takes(): a finger on the list never moves the drawer. A project's row has
// nothing to pull out, but it looks like its chats: the same pull must not
// send the whole page away.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;
  const SLOP = 10;
  const ROW = "#bookmarksContainer .bookmark[data-id]";
  const BUSY = ".is-renaming, .is-pending, .is-deleting, .is-draft, .is-undo-pending";
  let drag = null;
  let open = null;   // { row, tray, width, rowWidth, full, reach, armed, offset }

  function rowOf(target) {
    if (!root.classList.contains("native-tabs-ready") || App.chatSelect?.active?.()) return null;
    const row = target?.closest?.(ROW);
    return row && row.dataset.swipe !== "out" && !row.matches(BUSY) && !target.closest("input") ? row : null;
  }

  const base = () => App.motion?.ms?.("release") ?? 160;

  // Straight on the row, not as a custom property: that would be handed down
  // to everything in it, in every frame.
  function put(view, state) {
    view.frame = 0;
    if (view.row.dataset.swipe !== state) view.row.dataset.swipe = state;
    view.row.style.translate = `${view.offset.toFixed(2)}px`;
  }

  function follow(offset) {
    const view = open;
    view.offset = offset;
    view.frame ||= requestAnimationFrame(() => { if (view === open) put(view, "drag"); });
  }

  // The row goes on as fast as the finger let it go (px/ms, to the left < 0):
  // --ease-out starts at about twice its average speed. Answers how long.
  function glide(view, offset, speed = 0, state = "rest") {
    const way = offset - view.offset;
    if (view.frame) cancelAnimationFrame(view.frame);
    const ms = App.motion?.reduced?.() ? 0
      : way * speed > 0 ? Math.min(2 * base(), Math.max(base(), 2 * way / speed)) : 1.5 * base();
    view.offset = offset;
    view.row.style.transitionDuration = `${Math.round(ms)}ms`;
    put(view, state);
    return ms;
  }

  // Far enough that letting go settles the chat: the sign says so, both ways.
  function arm(view, armed) {
    if (view.armed === armed) return;
    view.armed = armed;
    view.tray.toggleAttribute("data-armed", armed);
    App.haptic?.("light");
  }

  function clear(view) {
    view.tray.remove();
    delete view.row.dataset.swipe;
    view.row.style.removeProperty("translate");
    view.row.style.removeProperty("transition-duration");
  }

  function close({ now = false, speed = 0 } = {}) {
    if (!open) return;
    const view = open;
    if (drag?.row === view.row) drag = null;
    const ms = glide(view, 0, speed);
    open = null;
    if (now || !ms) clear(view);
    // The same row can be pulled again before it has settled.
    else setTimeout(() => { if (view.tray.parentElement === view.row) clear(view); }, ms);
  }

  // Out at the left edge with its tray, then the list closes over it. Leaving
  // History meanwhile changes nothing: it was let go.
  function leave(view, speed) {
    open = null;
    const ms = glide(view, -(view.rowWidth + view.width), speed, "out");
    const done = () => {
      // The list takes a picture of the row as it closes; not of its buttons.
      view.tray.remove();
      view.full.run();
      clear(view);
    };
    if (ms) setTimeout(done, ms);
    else done();
  }

  function show(row) {
    const actions = App.chatRow?.actions(row.dataset.id, row.querySelector(":scope > .bookmark-menu-button")) || [];
    if (!actions.length) return false;
    const tray = document.createElement("div");
    tray.className = "bookmark-swipe";
    for (const { action, label, path, run } of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.setAttribute("aria-label", App.t(label));
      button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
      button.addEventListener("click", event => {
        event.stopPropagation();
        close({ now: true });
        run();
      });
      tray.append(button);
    }
    row.querySelector(":scope > .bookmark-swipe")?.remove();
    row.append(tray);
    const width = tray.offsetWidth, rowWidth = row.offsetWidth;
    open = { row, tray, width, rowWidth, full: actions.find(action => action.full), armed: false, offset: 0,
      reach: Math.max(width + 40, rowWidth * 0.55) };
    return true;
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
    drag = { id: event.pointerId, row, x: event.clientX, y: event.clientY, from: open ? open.offset : 0,
      moving: false, shut: shut || Boolean(open), samples: [{ x: event.clientX, t: event.timeStamp }] };
  }, true);

  document.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moving) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      // Up and down is the list's scroll; to the right there is nothing to show.
      if (Math.abs(dy) >= Math.abs(dx) || (dx > 0 && !drag.from) || (!open && !show(drag.row))) {
        if (drag.from) close();
        drag = null;
        return;
      }
      drag.moving = true;
      drag.start = dx > 0 ? SLOP : -SLOP;
      // Pick up a settling row where it is visible. Interrupt its transition
      // only with the first painted replacement, never on a vertical scroll.
      if (open.row.dataset.swipe === "rest") {
        const at = parseFloat(getComputedStyle(open.row).translate);
        if (Number.isFinite(at)) drag.from = at;
      }
      try { drag.row.setPointerCapture(drag.id); } catch (_) { /* captured by the browser */ }
    }
    const { samples } = drag;
    if (event.timeStamp > samples.at(-1).t) samples.push({ x: event.clientX, t: event.timeStamp });
    while (samples.length > 2 && event.timeStamp - samples[0].t > 80) samples.shift();
    const pulled = Math.min(0, drag.from + dx - drag.start);
    const past = -pulled - open.width;
    if (past <= 0 || open.full) {
      arm(open, Boolean(open.full) && -pulled > open.reach);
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
    const first = ended.samples[0], last = ended.samples.at(-1);
    const speed = event.timeStamp - last.t < 100 && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
    const flick = Math.abs(speed) > 0.3 ? Math.sign(speed) : 0;
    const lifted = event.type === "pointerup";
    if (lifted && open.armed && flick <= 0) { leave(open, speed); return; }
    arm(open, false);
    const stays = lifted && (flick ? flick < 0 : -open.offset > open.width / 2);
    if (!stays) { close({ speed }); return; }
    glide(open, -open.width, speed);
    if (!ended.from) App.haptic?.("light");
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
