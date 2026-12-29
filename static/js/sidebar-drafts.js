// The sidebar only needs this surface once a chat has a draft. Read the
// current keys again when loading finishes: it could already have been sent.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // composer-drafts.js
  const PROJECT = "project:";

  // Only link to real rows. Looking into a different project leaves a
  // chat reachable, unlike deletion, search filtering or a temporary chat.
  function draftRow(row, isShown) {
    const id = row.dataset.id;
    return id && id !== "new" && id !== "temporary" && isShown(row)
      && !row.matches(".is-ghost, .is-deleting, .is-away, [aria-hidden=true]")
      && !App.chatSnooze?.sleeping?.(id)
      && !App.connect?.isTemporary?.(id) && !App.temporaryChat?.token?.(id)
      && App.bookmarkUi?.canWrite?.(id) !== false;
  }

  function draw(container, keys, rows, { isShown, controlOf }) {
    const entries = new Map();
    const searching = document.getElementById("chatSearch")?.value.trim();
    const start = document.getElementById("newRunButton");
    if (start && keys.has("new")) entries.set("new", App.t("New chat"));
    // The new chat of a project has no row either.
    for (const key of keys) {
      const name = !key.startsWith(PROJECT) ? "" : key === PROJECT ? App.t("New project") : App.chatProjects?.about?.(key.slice(PROJECT.length))?.name;
      if (name) entries.set(key, name);
    }
    const label = App.t("Draft");
    for (const row of rows || container.querySelectorAll(":scope > .bookmark")) {
      const id = row.dataset.id;
      const show = keys.has(id) && draftRow(row, isShown);
      if (!show && !row.hasAttribute("data-draft")) continue;
      const title = row.querySelector(":scope > p");
      if (show) {
        if (row.dataset.draft !== label) row.dataset.draft = label;
        if (title?.textContent) entries.set(id, title.textContent);
      } else row.removeAttribute("data-draft");
      // Run rows have an explicit accessible name that masks the prefix.
      if (row.matches(".run-entry") && show) {
        if (row.getAttribute("aria-description") !== label) row.setAttribute("aria-description", label);
      } else if (row.getAttribute("aria-description") === label) row.removeAttribute("aria-description");
      if (title && title.dataset.draft !== row.dataset.draft) {
        title.classList.toggle("chat-draft-title", show);
        if (show) title.dataset.draft = label;
        else title.removeAttribute("data-draft");
      }
    }

    let list = document.getElementById("chatDrafts");
    if (!entries.size || searching || container.classList.contains("is-selecting")) { list?.remove(); return true; }
    if (!list) {
      list = document.createElement("details");
      list.id = "chatDrafts";
      list.setAttribute("data-i18n-skip", "");
      const heading = document.createElement("summary");
      heading.className = "chat-list-heading";
      heading.append(App.t("Drafts"), " ", document.createElement("span"));
      list.append(heading);
      list.addEventListener("click", event => {
        const key = event.target.closest("button")?.dataset.draftKey;
        if (!key || !list.isConnected || !App.composerDrafts.marked().has(key)) return;
        if (key.startsWith(PROJECT)) { list.open = false; App.chatProjects?.toDraft?.(key.slice(PROJECT.length), { focus: event.detail === 0 }); return; }
        const row = [...container.children].find(node => node.dataset.id === key && node.matches(".bookmark") && draftRow(node, isShown));
        const target = key === "new" ? start : row && controlOf(row);
        if (!target) return;
        list.open = false;
        target.click();
      });
      container.before(list);
    }
    const count = list.querySelector("summary > span");
    if (count.textContent !== String(entries.size)) count.textContent = entries.size;
    const buttons = new Map([...list.querySelectorAll("button")].map(button => [button.dataset.draftKey, button]));
    for (const [key, name] of entries) {
      let button = buttons.get(key);
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.dataset.draftKey = key;
        list.append(button);
      }
      if (button.textContent !== name) button.textContent = name;
      buttons.delete(key);
    }
    buttons.forEach(button => button.remove());
    return true;
  }

  App.sidebarDrafts = Object.freeze({ draw });
  App.chatList.draftsChanged();
})();
