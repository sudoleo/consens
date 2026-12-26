// =====================================================================
// native-list-swipe.js
// The iPhone app's History: a chat's row pulled to the left shows Pin and
// Delete beside it. Both are the row's own menu actions (firebase.js,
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
  let open = null;   // { row, tray, width, offset }

  function rowOf(target) {
    if (!root.classList.contains("native-tabs-ready") || App.chatSelect?.active?.()) return null;
    const row = target?.closest?.(ROW);
    return row && !row.matches(BUSY) && !target.closest("input") ? row : null;
  }

  function paint(view, state) {
    view.frame = 0;
    if (view !== open) return;
    if (view.row.dataset.swipe !== state) view.row.dataset.swipe = state;
    view.row.style.setProperty("--row-swipe", `${Math.round(view.offset)}px`);
  }

  function place(offset, following = false) {
    const view = open;
    view.offset = offset;
    if (following) {
      if (!view.frame) view.frame = requestAnimationFrame(() => paint(view, "drag"));
      return;
    }
    if (view.frame) cancelAnimationFrame(view.frame);
    paint(view, "rest");
  }

  function clear(view) {
    view.tray.remove();
    delete view.row.dataset.swipe;
    view.row.style.removeProperty("--row-swipe");
  }

  function close({ now = false } = {}) {
    if (!open) return;
    const view = open;
    if (drag?.row === view.row) drag = null;
    place(0);
    open = null;
    const ms = now || App.motion?.reduced?.() ? 0 : App.motion?.ms?.("release") ?? 160;
    if (!ms) clear(view);
    // The same row can be pulled again before it has settled.
    else setTimeout(() => { if (view.tray.parentElement === view.row) clear(view); }, ms);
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
    open = { row, tray, width: tray.offsetWidth, offset: 0 };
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
      moving: false, shut: shut || Boolean(open), lastX: event.clientX, lastT: event.timeStamp, velocity: 0 };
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
    if (event.timeStamp > drag.lastT) {
      drag.velocity = (event.clientX - drag.lastX) / (event.timeStamp - drag.lastT);
      drag.lastX = event.clientX;
      drag.lastT = event.timeStamp;
    }
    const pulled = drag.from + dx - drag.start;
    // Past its buttons the row only gives a little.
    const past = Math.min(0, pulled + open.width);
    place(Math.min(0, Math.max(pulled, -open.width) + past * 0.2), true);
  }, { capture: true, passive: true });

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
    const flick = event.timeStamp - ended.lastT < 100 && Math.abs(ended.velocity) > 0.3 ? Math.sign(ended.velocity) : 0;
    const stays = event.type === "pointerup" && (flick ? flick < 0 : -open.offset > open.width / 2);
    if (!stays) { close(); return; }
    place(-open.width);
    if (!ended.from) App.haptic?.("light");
  }
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  // The list scrolls away under it, or History makes way for another view.
  document.addEventListener("scroll", event => {
    if (open && !drag?.moving && event.target.contains?.(open.row)) close();
  }, { capture: true, passive: true });
  function watchDrawer() {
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
