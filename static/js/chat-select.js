// =====================================================================
// chat-select.js
// App.chatSelect: several chats of the sidebar at once: settle them, move
// them to a project or delete them.
//
// It starts with "Select" in a chat's menu (firebase.js), by name with
// nothing picked yet (commands.js), with a mouse also by Shift-click, for
// every chat from the open one to it. Cmd/Ctrl-click opens a chat in a tab of
// its own, as a link does (chat-address.js), and picks one more once some are.
// From then on a click on a row picks it instead of opening it, a bar over
// the sidebar's foot names the number and the actions, and Escape, its cross
// or taking the last pick back ends it. A picked chat keeps its place: the
// circle stands where its "…" was, so nothing in the list moves.
//
// The actions themselves belong to who does them for one chat: settling and
// deleting to firebase.js (App.bookmarkUi), moving to chat-projects.js. All
// of them send through send() here, one request for up to CHUNK chats.
// Chats on the user's own computer go to that computer instead
// (connect-archive.js); they cannot be moved, projects are kept at consens.
//
// Exports: window.App.chatSelect
//   start(id), stop(), active()   start() without an id picks none yet
//   possible()                     whether the list has a chat to pick
//   send(action, ids, projectId)   POST /bookmarks/bulk; resolves with
//        {done, missing, failed} as Sets, throws {stale} for another account
//        and whatever refused every chat alike (a deleted project)
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const CHUNK = 100;
  const ROWS = "#bookmarksContainer .bookmark[data-id]";
  const ICONS = Object.freeze({
    close: "M7 7l10 10M17 7 7 17",
    settle: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 12.3l2.4 2.4 4.6-4.9",
    delete: "M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12",
  });

  const picked = new Set();
  let anchor = null;      // where the next Shift-click starts
  let bar = null;
  let owner = "";

  // ---- Requests --------------------------------------------------------------

  async function send(action, ids, projectId = null) {
    const outcome = { done: new Set(), missing: new Set(), failed: new Set() };
    const { here, there } = App.connectArchive?.split(ids) || { here: ids, there: [] };
    const others = there.length ? App.connectArchive.send(action, there) : null;
    // Awaited below, also when consens refuses first.
    others?.catch(() => {});
    for (let start = 0; start < here.length; start += CHUNK) {
      const chunk = here.slice(start, start + CHUNK);
      try {
        const data = await App.chatProjects.request("POST", "/bookmarks/bulk", { action, ids: chunk,
          ...(action === "move" ? { project_id: projectId } : {}) });
        for (const key of Object.keys(outcome)) (data[key] || []).forEach(id => outcome[key].add(id));
      } catch (error) {
        if (error.stale || error.status === 404) throw error;
        console.warn(`Chats: ${action} failed:`, error);
        chunk.forEach(id => outcome.failed.add(id));
      }
    }
    if (others) for (const [key, found] of Object.entries(await others)) found.forEach(id => outcome[key].add(id));
    return outcome;
  }

  // ---- The picks ---------------------------------------------------------------

  function active() {
    return Boolean(bar);
  }
  function narrow() {
    return Boolean(window.matchMedia?.("(max-width: 1099px)").matches);
  }
  function selectable(row) {
    const id = row?.dataset.id;
    return Boolean(id) && !row.matches(".is-pending, .is-deleting, .is-undo-pending, .is-renaming")
      && (window.bookmarksData || []).some(meta => meta?.id === id);
  }
  // As the reader sees them; a chat with a run on screen can have two rows.
  function shownRows() {
    const seen = new Set();
    return [...document.querySelectorAll(ROWS)].filter(row => row.getClientRects().length
      && selectable(row) && !seen.has(row.dataset.id) && seen.add(row.dataset.id));
  }

  function possible() {
    return Boolean(window.auth?.currentUser) && [...document.querySelectorAll(ROWS)].some(selectable);
  }

  function start(id = "") {
    if (id) { picked.add(id); anchor = id; }
    else reveal();
    open();
    paint();
  }

  // The list may be out of sight when the selection starts by name.
  function reveal() {
    const sidebar = document.querySelector(".sidebar");
    const closed = narrow() ? !sidebar?.classList.contains("active") : sidebar?.classList.contains("collapsed");
    if (closed) App.commands?.run("sidebar");
  }

  function toggle(id) {
    if (!picked.delete(id)) picked.add(id);
    anchor = id;
    if (!picked.size) { stop(); return; }
    open();
    paint();
  }

  function range(id) {
    const ids = shownRows().map(row => row.dataset.id);
    const from = ids.indexOf(anchor || document.querySelector(`${ROWS}.is-active`)?.dataset.id);
    const to = ids.indexOf(id);
    if (from < 0 || to < 0) { start(id); return; }
    ids.slice(Math.min(from, to), Math.max(from, to) + 1).forEach(each => picked.add(each));
    anchor = anchor || ids[from];
    open();
    paint();
  }

  function stop({ focus = false } = {}) {
    if (!bar) return;
    const last = anchor;
    const node = bar;
    bar = null;
    anchor = null;
    picked.clear();
    paint();
    App.chatProjects?.closePicker?.();
    if (App.motion?.leave) App.motion.leave(node, () => node.remove());
    else node.remove();
    if (focus) document.querySelector(`${ROWS}[data-id="${window.CSS?.escape ? window.CSS.escape(last || "") : last}"] > p`)
      ?.focus({ preventScroll: true });
  }

  function paint() {
    const list = document.getElementById("bookmarksContainer");
    if (!list) return;
    list.classList.toggle("is-selecting", active());
    for (const row of list.querySelectorAll(".bookmark[data-id]")) {
      const on = picked.has(row.dataset.id);
      if (row.classList.contains("is-picked") !== on) row.classList.toggle("is-picked", on);
      const label = row.querySelector(":scope > p[role]");
      const can = active() && selectable(row);
      if (row.classList.contains("is-pickable") !== can) row.classList.toggle("is-pickable", can);
      if (!label) continue;
      if (can) label.setAttribute("aria-pressed", String(on));
      else label.removeAttribute("aria-pressed");
    }
    if (!bar) return;
    const count = picked.size;
    bar.querySelector(".chat-select-count").textContent = count ? App.t("{n} selected", { n: count }) : App.t("Select");
    bar.querySelectorAll('.chat-select-action:not([data-action="close"])').forEach(node => { node.disabled = !count; });
    const move = bar.querySelector('[data-action="move"]');
    const stays = [...picked].some(id => App.connect?.chat?.(id));
    move.disabled ||= stays;
    move.title = App.t(stays ? "Chats on your computer can’t be moved to a project" : "Move to project");
    // Settled where the chat lives: a program that does not know how says so by its missing button.
    bar.querySelector('[data-action="settle"]').disabled ||= [...picked].every(id => App.connectArchive?.can(id) === false);
  }

  // Rows come and go (a page loads, a chat is deleted elsewhere): the marks
  // follow, and a chat that is gone is no longer picked.
  function follow() {
    if (!active()) return;
    const known = new Set((window.bookmarksData || []).map(meta => meta?.id));
    const empty = !picked.size;
    [...picked].forEach(id => { if (!known.has(id)) picked.delete(id); });
    if (picked.size || empty) paint();
    else stop();
  }

  // ---- The bar -------------------------------------------------------------------

  function button(action, label, path) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "chat-select-action";
    node.dataset.action = action;
    node.setAttribute("aria-label", label);
    node.title = label;
    node.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    return node;
  }

  function open() {
    if (bar) return;
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar) return;
    owner = window.auth?.currentUser?.uid || "";
    bar = document.createElement("div");
    bar.className = "chat-select-bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Selected chats");
    const count = document.createElement("span");
    count.className = "chat-select-count";
    count.setAttribute("role", "status");
    count.setAttribute("data-i18n-skip", "");
    const move = button("move", "Move to project", App.chatProjects.icons.move);
    move.setAttribute("aria-haspopup", "menu");
    bar.append(button("close", "Cancel selection", ICONS.close), count,
      button("settle", "Settle", ICONS.settle), move, button("delete", "Delete", ICONS.delete));
    bar.addEventListener("click", event => {
      const chosen = event.target.closest(".chat-select-action");
      if (chosen) act(chosen, { keyboard: event.detail === 0 });
    });
    sidebar.append(bar);
  }

  async function act(control, { keyboard }) {
    const ids = [...picked];
    const action = control.dataset.action;
    if (action === "close") { stop({ focus: keyboard }); return; }
    if (action === "move") {
      App.chatProjects.pickFor(control, ids, { keyboard, onMove: () => stop() });
      return;
    }
    if (action === "delete") {
      const onComputers = App.connectArchive?.split(ids).there || [];
      const agreed = await App.confirm({
        title: ids.length === 1 ? "Delete this chat?" : App.t("Delete {n} chats?", { n: ids.length }),
        body: onComputers.length ? "This can’t be undone. Files that chats on your computer made stay in their folders there." : "This can’t be undone.", confirmLabel: "Delete", danger: true,
      });
      if (!agreed) return;
      stop();
      App.bookmarkUi.deleteChats(ids);
      return;
    }
    stop();
    App.bookmarkUi.settleChats(ids, { keyboard });
  }

  // ---- Rows, before their own clicks (capture) ----------------------------------

  document.addEventListener("click", event => {
    const row = event.target.closest?.(ROWS);
    if (!row || event.target.closest("input")) return;
    // One finger has no modifier; a mouse's opens the selection.
    const extend = event.shiftKey, add = event.metaKey || event.ctrlKey;
    if (!active() && !extend && !add) return;
    if (!active() && event.target.closest(".bookmark-menu-button")) return;
    if (!active() && add && !extend) {
      event.preventDefault();
      event.stopPropagation();
      App.chatAddress?.openTab(row.dataset.id);
      return;
    }
    if (!active() && !selectable(row)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!selectable(row)) return;
    if (extend) range(row.dataset.id);
    else toggle(row.dataset.id);
  }, true);
  // Shift-click selects chats, not the words between them.
  document.addEventListener("mousedown", event => {
    if (event.shiftKey && event.target.closest?.(ROWS)) event.preventDefault();
  }, true);
  // A selection has no menu per row.
  document.addEventListener("contextmenu", event => {
    if (!active() || !event.target.closest?.(ROWS)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  document.addEventListener("keydown", event => {
    if (!active()) return;
    if (event.key === "Escape") {
      // A dialog or the project menu over the bar closes first.
      if (event.defaultPrevented || document.querySelector("dialog[open]") || App.popover?.anyOpen?.()) return;
      event.preventDefault();
      event.stopPropagation();
      stop({ focus: Boolean(event.target.closest?.(".chat-select-bar")) });
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    const row = event.target.closest?.(`${ROWS} > p`)?.parentElement;
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    if (selectable(row)) toggle(row.dataset.id);
  }, true);

  // The list is out of sight: a selection nobody sees must not wait there.
  function watch() {
    const sidebar = document.querySelector(".sidebar");
    if (sidebar && typeof MutationObserver === "function") {
      new MutationObserver(() => {
        if (active() && !sidebar.getClientRects().length) stop();
        else if (active() && narrow() && !sidebar.classList.contains("active")) stop();
        else if (active() && sidebar.classList.contains("collapsed")) stop();
      }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    }
    const list = document.getElementById("bookmarksContainer");
    if (list && typeof MutationObserver === "function") new MutationObserver(follow).observe(list, { childList: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch, { once: true });
  else watch();
  window.addEventListener("consensio:auth-state", () => {
    if (active() && (window.auth?.currentUser?.uid || "") !== owner) stop();
  });

  App.chatSelect = Object.freeze({ start, stop, active, possible, send });
})();
