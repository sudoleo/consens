// The "…" on the project page, on its tile, on its row in the sidebar
// (sidebar-pins.js) and in the panel beside its chats (connect-panel.js). Tile
// and row have no controls for the chats in it.
//
// Exports: window.App.projectMenu.open(button, id, {keyboard, place, chat, stop, overview, title})
//   place   where the folder lies
//   chat    a new chat is something else there than the field
//   stop()  halts everything in it; null while nothing goes on
//   title   where its name stands, which becomes a field for another one
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const projects = App.chatProjects, { menus } = projects;
  const NAME_CHARS = 80;
  const ICONS = Object.freeze({
    // As a chat's (firebase.js).
    pin: "M12 16v5M8.5 3h7M10 3v5.5L6.5 13v3h11v-3L14 8.5V3",
    setup: "m5 5 7 7-7 7M13 19h6",
    newChat: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M17.4 3.6a1.8 1.8 0 0 1 2.6 2.6L11.6 14.6 8 16l1.4-3.6Z",
    rename: "M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4",
    delete: "M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12",
    out: "M4 4.5l15.5 15.5M9.9 6.2a9.6 9.6 0 0 1 2.1-.2c5 0 8 4.2 8.8 6a14 14 0 0 1-2.4 3.2M6.6 8a13.6 13.6 0 0 0-3.4 4c.8 1.8 3.8 6 8.8 6a9.4 9.4 0 0 0 4-.9M10 10.4a2.6 2.6 0 0 0 3.6 3.7",
    stop: "M7.5 5.5h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z",
  });

  function open(button, id, { keyboard = false, place = "", chat = false, stop = null, overview = false, title = document.getElementById("projectPageTitle") } = {}) {
    if (overview && !button.isConnected) return;
    if (menus.openAtButton() === button) { menus.close(); return; }
    const project = projects.about(id);
    if (!project) return;
    const { folder } = project;
    const source = folder || App.connectFolders?.of(projects.leadOf(id)?.id);
    const row = button.closest(".sidebar-pin") || button;
    const menu = menus.openAt(button, row, App.t("Project options: {name}", { name: project.hint ? `${project.name} · ${project.hint}` : project.name }));
    // What a folder is called and what lies in it is the computer's.
    const pinned = projects.pinned(id), entries = [["pin", ICONS.pin, pinned ? "Unpin from sidebar" : "Pin to sidebar"]];
    if (chat && !overview) entries.push(["new", ICONS.newChat, "New chat"]);
    if (!folder) entries.push(["rename", ICONS.rename, "Rename"]);
    if (!overview) {
      if (!folder) entries.push(["instructions", App.projectInstructions?.icon, "Instructions"]);
      if (stop) entries.push(["stop", ICONS.stop, "Stop all"]);
    }
    if (source && App.connectAccess?.of?.(source.device)?.setups) entries.push(["setup", ICONS.setup, "Setup commands"]);
    entries.push(folder ? ["out", ICONS.out, "Hide project"] : ["delete", ICONS.delete, "Delete project"]);
    if (place) {
      const words = Object.assign(document.createElement("span"), { className: "bookmark-menu-note", textContent: place, translate: false });
      words.dataset.i18nSkip = "";
      menu.append(words);
    }
    for (const [action, icon, label] of entries) {
      const item = menus.menuItem(icon, label);
      item.dataset.action = action;
      if (action === "delete") item.classList.add("is-destructive");
      menu.append(item);
    }
    menus.place(menu, button);
    row.classList.add("has-menu");
    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      const fromKeys = keyboard || event.detail === 0;
      // The others move the focus themselves: to a field, a dialog or Undo.
      menus.close({ focus: fromKeys && ["stop", "pin"].includes(item.dataset.action) });
      ({ setup: () => setups(button, source), pin: () => projects.pin(id, !pinned), new: () => projects.newChat(id), stop, out: () => projects.takeOut(id, { keyboard: fromKeys }), rename: () => startRename(project, title),
        instructions: () => App.projectInstructions?.open(id, { opener: button }), delete: () => projects.remove(id, { keyboard: fromKeys }) })[item.dataset.action]?.();
    });
    menu.tabIndex = -1;
    if (keyboard) menu.querySelector(".bookmark-menu-item")?.focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
  }

  async function setups(button, { device, id }) {
    if (!await App.connectAccess.ready(device) || !button.isConnected) return;
    const menu = menus.openAt(button, button, App.t("Setup commands"));
    menu.classList.add("project-setups");
    menu.tabIndex = -1;
    const note = document.createElement("div");
    note.className = "bookmark-menu-note";
    note.setAttribute("role", "status");
    menu.append(note);
    async function show(body) {
      menu.inert = true;
      note.textContent = App.t("Loading…");
      menus.place(menu, button);
      try {
        const { setups } = await App.connect.ask(device, "POST", "/access/folders/" + id + "/setups", body, { sign: true });
        if (!menu.isConnected) return;
        menu.replaceChildren(note);
        note.textContent = setups.length ? App.t("Always allowed in this project") : App.t("No setup commands are always allowed.");
        for (const { id, command } of setups) {
          const item = menus.menuItem(ICONS.delete, App.t("Remove permission"), { content: true });
          const line = document.createElement("code");
          line.textContent = command;
          line.dir = "ltr";
          item.lastElementChild.prepend(line);
          item.addEventListener("click", () => show({ remove: id }));
          menu.append(item);
        }
      } catch {
        note.textContent = App.t("Couldn’t update setup permissions. Try again.");
      } finally {
        menu.inert = false;
        if (menu.isConnected) {
          menus.place(menu, button);
          (menu.querySelector("button") || menu).focus({ preventScroll: true });
        }
      }
    }
    await show({});
  }

  // Where its name stands. Enter or leaving the field saves, Escape keeps what was there.
  function startRename({ id, name }, title) {
    // On a tile and a row the name stands in the button that opens the project, where no field can be.
    const inside = title?.closest("button"), node = (inside || title)?.parentElement;
    if (!node || node.classList.contains("is-renaming")) return;
    const input = Object.assign(document.createElement("input"), { type: "text", className: "bookmark-rename-input", value: name, maxLength: NAME_CHARS, placeholder: "Project name", autocomplete: "off", spellcheck: false });
    input.setAttribute("aria-label", "Project name");
    input.setAttribute("enterkeyhint", "done");
    if (inside) { input.classList.add("project-name-field"); node.classList.add("has-name-field"); }
    node.classList.add("is-renaming");
    (inside || title).after(input);
    input.focus({ preventScroll: true });
    input.select();
    let over = false;
    const end = save => {
      if (over) return;
      over = true;
      const said = input.value.replace(/\s+/g, " ").trim();
      input.remove();
      node.classList.remove("is-renaming", "has-name-field");
      if (document.activeElement === document.body || !document.activeElement) (inside || title).focus({ preventScroll: true });
      if (save) projects.rename(id, said);
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (App.isComposingKey(event)) return;
      if (event.key === "Enter") { event.preventDefault(); end(true); }
      else if (event.key === "Escape") { event.preventDefault(); end(false); }
    });
    input.addEventListener("blur", () => end(true));
  }

  App.projectMenu = Object.freeze({ open });
})();
