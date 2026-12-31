// =====================================================================
// chat-archive.js
// App.chatArchive: the archive of settled chats, "Archived chats" in the
// account menu (on a phone in Settings, under Account). Settle in a chat's
// menu (firebase.js settleBookmark) moves
// a chat out of the sidebar list and into here; the server keeps the mark
// (bookmarks.py settle_bookmark). This dialog lists the archive, the
// latest settled first, finds a chat by its name or question, opens it,
// unarchives it into the list (where it was, pin and project included) or
// deletes it.
//
// A settled chat that gets a new answer is active again by itself
// (persistence_guard._reopen_settled): a follow-up asked in a chat opened
// from here brings it back into the list.
//
// Exports: window.App.chatArchive
//   open({opener})   the dialog, with the archive loaded afresh
//   close()
//   reset()          logout: closes it and forgets the list
// Call-time dependencies: window.auth, App.modalDialog, App.confirm,
// App.bookmarkUi (firebase.js: unarchive, deleteChat), window.openBookmark.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  let dialog = null;
  let chats = [];      // as the server sent them: the latest settled first
  let loaded = false;
  let failed = false;
  let readingComputers = false;
  const pending = new Set();
  const seen = new Set();
  let epoch = 0;       // a newer load, a close or a logout ends an older one
  let notice = "";     // what the last action did, under the list
  let away = [];       // computers that did not say what they have (connect-archive.js)

  function t(text, params) {
    return App.t ? App.t(text, params) : text.replace(/\{(\w+)\}/g, (_, key) => params?.[key] ?? "");
  }

  function stale(user, generation) {
    return window.auth?.currentUser !== user || App.authState?.generation !== generation;
  }

  async function call(method, path) {
    const user = window.auth?.currentUser;
    if (!user) throw Object.assign(new Error("Authentication required"), { stale: true });
    const generation = App.authState?.generation;
    const token = await user.getIdToken(false);
    if (stale(user, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
    const response = await fetch(path, { method, headers: { Authorization: "Bearer " + token } });
    const data = await response.json().catch(() => ({}));
    if (stale(user, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
    if (!response.ok) throw Object.assign(new Error(`Request failed (${response.status})`), { status: response.status });
    return data;
  }

  const BIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12"/></svg>';
  const RESTORE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h18v4H3zM5 8v11h14V8M12 17v-6m-3 3 3-3 3 3"/></svg>';
  const MORE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';
  const phone = window.matchMedia?.("(max-width: 640px)");

  function nameOf(chat) {
    return String(chat?.title || chat?.query || "").replace(/\s+/g, " ").trim() || t("(untitled)");
  }

  // ---- The dialog ------------------------------------------------------------

  function build() {
    if (dialog?.isConnected) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "chatArchiveDialog";
    dialog.className = "modal";
    dialog.setAttribute("aria-labelledby", "chatArchiveTitle");
    dialog.innerHTML = `
      <div class="modal-content share-modal-content chat-archive-content">
        <button type="button" class="close close-button chat-archive-close" aria-label="Close dialog">${App.closeIcon?.() || ""}</button>
        <h2 id="chatArchiveTitle">Archived chats</h2>
        <div class="chat-archive-body">
          <p class="chat-archive-lede" hidden>Chats you settled wait here. A new question in one of them brings it back to your chats.</p>
          <input type="search" class="chat-archive-search" placeholder="Search archived chats"
                 aria-label="Search archived chats" autocomplete="off" spellcheck="false" hidden>
          <ul class="chat-archive-list"></ul>
          <p class="chat-archive-status" role="status"></p>
        </div>
      </div>`;
    document.body.append(dialog);
    App.modalDialog?.bind(dialog, { onClose: () => { epoch += 1; } });
    dialog.querySelector(".chat-archive-close").addEventListener("click", close);
    dialog.querySelector(".chat-archive-search").addEventListener("input", () => {
      notice = "";
      render();
    });
    const list = dialog.querySelector(".chat-archive-list");
    list.addEventListener("click", event => {
      const control = event.target.closest("[data-action]");
      const row = control?.closest("li[data-id]");
      if (!control || !row || control.disabled) return;
      const id = row.dataset.id;
      if (control.dataset.action === "open") openChat(id);
      else if (control.dataset.action === "more") toggleRowMenu(row, control);
      else if (control.dataset.action === "unarchive") unarchive(id, row);
      else if (control.dataset.action === "delete") remove(id, row);
    });
    bindLongPress(list);
    return dialog;
  }

  // ---- On a phone: a row's actions in a sheet -----------------------------------
  // The chat list's language (firebase.js showBookmarkMenu): the row's "···",
  // or a long press on it, opens Unarchive and Delete as a sheet. Only a
  // phone draws the "···" (a larger screen keeps the two buttons). The menu
  // lives in the dialog, so the sheet rises in the dialog's layer.
  let rowMenu = null;

  function closeRowMenu({ focus = false } = {}) {
    if (!rowMenu) return;
    const { menu, button, row } = rowMenu;
    rowMenu = null;
    button.setAttribute("aria-expanded", "false");
    row.classList.remove("has-menu");
    if (App.popover) {
      App.popover.leave(menu, () => {
        App.popover.unregister(menu);
        menu.remove();
      });
    } else menu.remove();
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  function toggleRowMenu(row, button) {
    if (rowMenu?.button === button) { closeRowMenu(); return; }
    closeRowMenu();
    const menu = document.createElement("div");
    menu.className = "bookmark-menu chat-archive-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", button.getAttribute("aria-label") || t("Chat options"));
    [["unarchive", "Unarchive", RESTORE_ICON], ["delete", "Delete", BIN_ICON]].forEach(([action, label, icon]) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `bookmark-menu-item${action === "delete" ? " is-destructive" : ""}`;
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
      item.dataset.action = action;
      item.innerHTML = icon;
      const text = document.createElement("span");
      text.textContent = label;
      item.append(text);
      menu.append(item);
    });
    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      closeRowMenu();
      if (item.dataset.action === "unarchive") unarchive(row.dataset.id, row);
      else remove(row.dataset.id, row);
    });
    App.popover?.register(menu, { close: options => closeRowMenu(options) });
    App.popover?.opened(menu, { trigger: button });
    dialog.append(menu);
    button.setAttribute("aria-expanded", "true");
    row.classList.add("has-menu");
    rowMenu = { menu, button, row };
    App.popover?.menuKeys?.(menu, {
      items: () => [...menu.querySelectorAll(".bookmark-menu-item")],
      close: options => closeRowMenu(options),
      opener: button,
    });
    menu.tabIndex = -1;
    menu.focus({ preventScroll: true });
  }

  // A long press on a row opens its sheet, with a light tick; the click the
  // finger leaves when it lifts lands nowhere.
  function bindLongPress(list) {
    let press = null;
    const end = () => { if (press) clearTimeout(press.timer); press = null; };
    list.addEventListener("pointerdown", event => {
      end();
      if (event.pointerType !== "touch" || !event.isPrimary || !phone?.matches) return;
      const row = event.target.closest("li[data-id]");
      const button = row?.querySelector(".chat-archive-more");
      if (!button || button.disabled || event.target.closest(".chat-archive-actions")) return;
      const started = { id: event.pointerId, x: event.clientX, y: event.clientY, fired: false };
      started.timer = setTimeout(() => {
        started.fired = true;
        try { App.haptic?.("light"); } catch (_) { /* the bridge is optional */ }
        toggleRowMenu(row, button);
      }, 450);
      press = started;
    });
    list.addEventListener("pointermove", event => {
      if (press && !press.fired && event.pointerId === press.id
        && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) end();
    });
    ["pointerup", "pointercancel"].forEach(type => list.addEventListener(type, event => {
      if (!press || event.pointerId !== press.id) return;
      if (press.fired && type === "pointerup") {
        const swallow = click => { click.preventDefault(); click.stopPropagation(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 400);
      }
      end();
    }));
    list.addEventListener("contextmenu", event => {
      if (phone?.matches && event.target.closest("li[data-id]")) event.preventDefault();
    });
  }

  function query() {
    return String(dialog?.querySelector(".chat-archive-search")?.value || "").replace(/\s+/g, " ").trim();
  }

  // Name and question, like the sidebar search (app-init.js filterBookmarks).
  function matches(chat, words) {
    if (!words.length) return true;
    const text = `${nameOf(chat)} ${chat.query || ""}`.toLocaleLowerCase();
    return words.every(word => text.includes(word));
  }

  function rowFor(chat) {
    const item = document.createElement("li");
    item.dataset.id = chat.id;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "chat-archive-open";
    open.dataset.action = "open";
    // The chat's own words stay as they are, in the row and in the tooltip
    // that shows a name the row cuts off; the date is translated by t().
    open.setAttribute("data-i18n-skip", "");
    open.title = nameOf(chat);
    const name = document.createElement("span");
    name.className = "chat-archive-name";
    name.setAttribute("data-i18n-skip", "");
    name.textContent = nameOf(chat);
    open.append(name);
    const when = App.format?.date?.(chat.archived_at);
    if (when) {
      const line = document.createElement("span");
      line.className = "chat-archive-when";
      const computer = App.connect?.chat?.(chat.id) ? App.connect.chatComputer(chat.id) : "";
      line.textContent = [t("Settled {date}", { date: when }), computer].filter(Boolean).join(" · ");
      open.append(line);
    }
    const actions = document.createElement("div");
    actions.className = "chat-archive-actions";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "chat-archive-restore";
    back.dataset.action = "unarchive";
    // The word on a desktop, the lidded box on a phone (components-modals.css),
    // where the word would leave the name two narrow lines.
    back.innerHTML = RESTORE_ICON;
    back.title = "Unarchive";
    const word = document.createElement("span");
    word.textContent = "Unarchive";
    back.append(word);
    // The chat menu's bin: a word in every row would leave the name no room.
    const del = document.createElement("button");
    del.type = "button";
    del.className = "chat-archive-delete";
    del.dataset.action = "delete";
    del.setAttribute("aria-label", "Delete");
    del.title = "Delete";
    del.innerHTML = BIN_ICON;
    // A phone shows the "···" in their place (components-modals.css).
    const more = document.createElement("button");
    more.type = "button";
    more.className = "chat-archive-more";
    more.dataset.action = "more";
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-label", t("Chat options: {title}", { title: nameOf(chat) }));
    more.setAttribute("data-i18n-skip", "");
    more.innerHTML = MORE_ICON;
    actions.append(back, del, more);
    item.append(open, actions);
    if (pending.has(chat.id)) busy(item, true);
    return item;
  }

  function render() {
    if (!dialog) return;
    const list = dialog.querySelector(".chat-archive-list");
    const search = dialog.querySelector(".chat-archive-search");
    const status = dialog.querySelector(".chat-archive-status");
    const shown = query();
    const words = shown.toLocaleLowerCase().split(" ").filter(Boolean);
    const found = chats.filter(chat => matches(chat, words));
    // A redraw takes the rows away: their sheet goes with them.
    closeRowMenu();
    list.replaceChildren(...found.map(rowFor));
    // A search field over an empty archive would only ask for nothing; the
    // empty archive says itself how a chat gets here.
    search.hidden = !chats.length && !shown;
    dialog.querySelector(".chat-archive-lede").hidden = !chats.length;
    let text = notice;
    if (!text && failed) text = chats.length ? "Archived chats from consens.io couldn’t be loaded. Showing chats from your computers."
      : "Your archived chats couldn’t be loaded. Try again.";
    if (!text && away.length) text = t("{computer} isn’t reachable. Its archived chats are missing here.", { computer: away.join(", ") });
    if (!text && !found.length) {
      if (!loaded || readingComputers) text = "Loading…";
      else text = shown ? t("No archived chats match “{shown}”", { shown }) : "Chats you mark as settled in their menu wait here.";
    }
    status.textContent = text;
    status.hidden = !text;
  }

  function add(more) {
    // Keep an id even after a restore: another page may still include it.
    for (const chat of more) {
      if (typeof chat?.id !== "string" || seen.has(chat.id) || App.bookmarkUi?.canWrite?.(chat.id) === false) continue;
      seen.add(chat.id);
      chats.push(chat);
    }
    const time = chat => Date.parse(chat.archived_at) || 0;
    chats.sort((a, b) => time(b) - time(a));
  }

  async function load() {
    const mine = ++epoch;
    loaded = false;
    failed = false;
    pending.clear();
    seen.clear();
    readingComputers = Boolean(App.connectArchive);
    chats = [];
    away = [];
    render();
    // The computers answer beside consens and never hold its archive back.
    const computers = App.connectArchive?.load(more => {
      if (mine !== epoch) return false;
      add(more);
      render();
    })
      .then(names => { if (mine === epoch) away = names; }, () => {})
      .finally(() => { if (mine === epoch) { readingComputers = false; render(); } });
    try {
      const data = await call("GET", "/bookmarks/archived");
      if (mine !== epoch) return;
      add(Array.isArray(data.bookmarks) ? data.bookmarks : []);
      loaded = true;
    } catch (error) {
      if (error.stale || mine !== epoch) return;
      console.warn("Archived chats unavailable:", error);
      failed = true;
    }
    render();
    await computers;
    if (mine === epoch && loaded) App.archiveCount?.exact(chats.map(chat => chat.id));
  }

  function open({ opener } = {}) {
    if (!window.auth?.currentUser) return;
    const element = build();
    const search = element.querySelector(".chat-archive-search");
    search.value = "";
    notice = "";
    chats = [];
    if (App.modalDialog) {
      if (!App.modalDialog.isOpen(element)) App.modalDialog.open(element, { opener, focus: element.querySelector(".chat-archive-close") });
    } else element.setAttribute("open", "");
    load();
  }

  function close() {
    if (!dialog) return;
    closeRowMenu();
    epoch += 1;
    if (App.modalDialog) App.modalDialog.close(dialog);
    else dialog.removeAttribute("open");
  }

  function forget(id) {
    chats = chats.filter(chat => chat.id !== id);
    App.archiveCount?.mark([id], false);
  }

  function busy(row, value) {
    row.querySelectorAll("button").forEach(button => { button.disabled = value; });
  }

  // ---- What is done with a chat ----------------------------------------------

  // On a phone the archive opens from Settings (settings-phone.js): the
  // chat is what comes next, so Settings goes with it. It goes unseen while the
  // archive still covers it: fading, it would light up between the two.
  function openChat(id) {
    const settings = document.getElementById("systemPromptModal");
    // In the iPhone app it leaves with History below it, to the left (native-navigation.css).
    dialog.classList.add("goes-on");
    setTimeout(() => dialog.classList.remove("goes-on"), 600);
    close();
    if (App.modalDialog?.isOpen?.(settings)) {
      settings.style.transition = "none";
      App.modalDialog.close(settings);
      setTimeout(() => settings.style.removeProperty("transition"), 100);
    }
    window.openBookmark?.(id);
  }

  async function unarchive(id, row) {
    const chat = chats.find(item => item.id === id);
    if (!chat || pending.has(id) || !App.bookmarkUi?.unarchive) return;
    pending.add(id);
    busy(row, true);
    const mine = epoch;
    try {
      const restored = await App.bookmarkUi.unarchive(id);
      if (mine !== epoch) return;
      if (!restored) return;
      forget(id);
      notice = "Chat unarchived. It’s back in your chats.";
    } catch (error) {
      if (error?.stale || mine !== epoch) return;
      // Gone meanwhile (deleted in another tab): it is not in the archive either.
      if (error?.status === 404) forget(id);
      notice = error?.status === 404 ? "This chat no longer exists."
        : App.connectArchive?.why([id]) || "This chat couldn’t be unarchived. Try again.";
    } finally {
      if (mine === epoch) { pending.delete(id); render(); }
    }
  }

  async function remove(id, row) {
    const chat = chats.find(item => item.id === id);
    if (!chat || pending.has(id) || !App.bookmarkUi?.deleteChat) return;
    const mine = epoch;
    const confirmed = App.confirm ? await App.confirm({
      title: "Delete this chat?",
      body: App.connect?.chat?.(id)
        ? t("It is deleted from {computer}. Files the chat made stay in its folder there.", { computer: App.connect.chatComputer(id) })
        : "It will be deleted for good, with its answers.",
      confirmLabel: "Delete",
      danger: true,
    }) : true;
    // A computer that answered meanwhile has drawn the rows anew.
    if (!confirmed || mine !== epoch || pending.has(id) || !chats.some(item => item.id === id)) return;
    pending.add(id);
    busy([...dialog.querySelectorAll("li[data-id]")].find(item => item.dataset.id === id) || row, true);
    try { await App.bookmarkUi.deleteChat(id); }
    finally {
      if (mine === epoch) { pending.delete(id); render(); }
    }
    if (mine !== epoch) return;
    App.archiveCount?.doubt();
    // deleteBookmark says itself when it failed; the archive as the server
    // keeps it shows whether the chat is gone.
    if (dialog && App.modalDialog?.isOpen?.(dialog) !== false) {
      notice = "";
      await load();
    }
  }

  function reset() {
    close();
    pending.clear();
    seen.clear();
    chats = [];
    loaded = false;
    failed = false;
    notice = "";
  }

  App.chatArchive = Object.freeze({ open, close, reset, gone(id) {
    if (chats.some(chat => chat.id === id)) { forget(id); render(); }
  } });
})();
