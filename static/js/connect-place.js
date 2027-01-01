// App.connectPlace: the menu in which the user picks where a chat of an own
// plan works (docs/connect.md "An echten Projekten arbeiten"): one of the
// folders, another one, none, or the whole computer. One level, so everything
// there is to choose is seen at once. connect-access.js has the button (or the
// row in the (+) menu, then `button` is the plus), knows
// what holds now and asks the computer; this only draws.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectAccess: access } = App;
  const t = (text, vars) => App.t(text, vars);
  const CHECK = "M5 12.5l4.5 4.5L19 7.5", PLUS = "M12 5v14M5 12h14";
  const FOLDER = "M3.5 7.4a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1 1.2h6.9a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z";
  const NONE = "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM6.4 17.6 17.6 6.4";
  const COMPUTER = "M5.5 5.5h13a1 1 0 0 1 1 1v9h-15v-9a1 1 0 0 1 1-1zM2.5 18.5h19";
  const BRANCH = "M7 8v8M9 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM19 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM17 10c0 4-8 2-8 6";
  const FORK = "M4 12h5M9 12l5.5-5H20M9 12l5.5 5H20";
  const AUTO = "M5.5 6.5 11 12l-5.5 5.5M12.5 6.5 18 12l-5.5 5.5";
  let menu = null, button = null, drawn = "";

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  // Names and sentences with a name in them are no texts of the page.
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function icon(path, className = "") {
    const mark = el("span", className);
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
    return mark;
  }

  function row(key, name, { path = FOLDER, note = "", chosen = null, disabled = false, raw = false, run }) {
    const node = el("button", "bookmark-menu-item place-row");
    node.type = "button";
    node.tabIndex = -1;
    node.disabled = disabled;
    node.dataset.key = key;
    if (chosen) node.setAttribute("aria-current", "true");
    const words = el("span", "place-words"), label = el("span", "place-name", name);
    words.append(raw ? given(label) : label);
    if (note) words.append(given(el("small", "place-note", t(note))));
    const mark = icon(path, "folder-art");
    node.append(mark, words);
    if (chosen) node.append(icon(CHECK, "place-check"));
    node.addEventListener("click", run);
    return { node, mark };
  }

  // What to do at the computer, right under the row that asked for it. The
  // line is this page's own: a computer's reply is never shell input.
  function todo(at, what) {
    const folder = what === "folder" && at.own.local?.folder;
    const words = access.waiting(at.device, what) || (folder === "away" ? t("Open consens directly on this computer and try again.")
      : folder === "timeout" ? t("Time ran out. Try again at the computer.")
        : folder === "failed" ? t("Couldn’t open the folder. Try again on your computer.")
          : folder === "cancelled" ? t("No folder selected. You can try again.") : "");
    if (!words) return [];
    if ((!at.own.command && folder !== "terminal") || at.own.asking !== what) return [given(el("p", "place-todo", words))];
    const where = connect.systemOf(connect.devices().find(item => item.id === at.device)?.platform), vars = { computer: connect.deviceName(at.device) };
    const box = el("div", "place-todo"), line = given(el("code", "", access.line(at.device, what)));
    const copy = el("button", "place-copy", "Copy the command");
    copy.type = "button";
    copy.setAttribute("aria-live", "polite");
    copy.addEventListener("click", () => App.copyText(line.textContent, copy));
    box.append(given(el("p", "", t(where === "windows" ? "Open PowerShell on {computer}, paste this and press Enter:" : where === "mac" ? "Open the Terminal app on {computer}, paste this and press Return:" : "Open the Terminal app on {computer}, paste this and press Enter:", vars))), line, copy);
    return [box];
  }

  // The branch a new worktree begins with, as the server has it by then.
  function begins(work) {
    const box = el("label", "place-base", "Begins with"), select = el("select", "place-branch");
    select.dataset.key = "base";
    for (const name of access.starts(work)) select.append(given(Object.assign(el("option", "", name), { value: name })));
    select.value = work.base || work.branches.first;
    select.addEventListener("change", () => access.setBase(select.value));
    box.append(select);
    return box;
  }

  function parts(at) {
    const { device, chat, own, now, has, granted, copy, auto } = at;
    const pick = (level, folder) => { close({ focus: true }); access.choose(level, folder); };
    const divider = () => el("div", "bookmark-menu-divider"), list = [el("p", "place-title", "Chat works in")];
    if (chat && granted >= 1 && own.folders.some(folder => folder.id !== has?.id)) list.push(el("p", "place-hint", "Another folder starts a new chat."));
    if (granted >= 1) for (const folder of own.folders) {
      const made = row(`folder:${folder.id}`, folder.name, { raw: true, note: folder.gone ? "No longer there" : access.placeOf(own.folders, folder), disabled: folder.gone,
        chosen: now.access === "folder" && now.id === folder.id, run: () => pick("folder", folder) });
      App.connectFolders?.decorate?.(made.mark, device, folder.id);
      list.push(made.node);
    }
    if (connect.handheld() && granted >= 1) list.push(given(el("p", "place-hint", t("You choose new folders on {computer}.", { computer: connect.deviceName(device) }))));
    else {
      const what = granted >= 1 ? "folder" : "access";
      list.push(row("choose", granted >= 1 && own.folders.length ? "Choose another folder" : "Choose a folder", { path: PLUS, run: () => access.askThere(device, what, "folder") }).node,
        ...(what === "folder" || own.wanted === "folder" ? todo(at, what) : []));
    }
    const toggle = (key, name, on, options) => {
      const line = row(key, name, options).node;
      line.setAttribute("role", "switch");
      line.setAttribute("aria-checked", String(on));
      line.append(el("span", "place-switch"));
      return line;
    };
    const { work } = at, switches = [];
    if (work) {
      list.push(divider(), el("p", "place-title", "How this chat works"));
      const notes = {
        auto: work.branches !== null ? "In the project folder. While another chat works there, in a worktree of its own." : "In the project folder. While another chat works there, in a copy of its own.",
        project: "Waits while another chat works there.",
        apart: work.branches === null ? "The folder stays as it is until you take the changes over." : work.branches
          ? "On a branch of its own. It comes into the project once you merge it." : "On a branch of its own. In a folder without Git it is a copy.",
      };
      for (const { mode, name } of access.ways(work)) list.push(row(`work:${mode}`, name, { path: { auto: FORK, project: FOLDER, apart: BRANCH }[mode], note: notes[mode], chosen: work.mode === mode, run: () => access.setWork(mode) }).node);
      if (work.mode === "apart" && work.branches && access.starts(work).length > 1) list.push(begins(work));
      else if (work.mode === "apart" && work.failed) list.push(el("p", "place-hint", work.wish ? t("The branches could not be loaded. It begins with {branch}.", { branch: work.wish }) : "The branches could not be loaded. It begins with the main one."));
    }
    if (copy !== null) {
      switches.push(toggle("copy", "In a copy of its own", copy, { path: "M9.5 8.5h9A1.5 1.5 0 0 1 20 10v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 19v-9a1.5 1.5 0 0 1 1.5-1.5zM16 5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16",
        note: "The folder stays as it is until you take the changes over.", run: () => access.setCopy(!copy) }));
    }
    if (auto !== null) switches.push(toggle("auto", "Full auto", auto, { path: AUTO, note: (chat ? App.chatProjects?.handsOut?.(chat) : App.chatProjects?.leads?.())
      ? t("This chat can read the project. Its tasks make changes. Full auto skips command and address prompts for both. Merges still need your approval.") : at.autoNote, run: () => access.setAuto(!auto) }));
    if (switches.length) list.push(divider(), ...switches);
    const running = chat && window.isRunActive?.(), lower = level => running && (has?.access === "all" || (has?.access === "folder" && level === "own"));
    list.push(divider(),
      row("own", "No folder", { path: NONE, chosen: now.access === "own", note: lower("own") ? "Ends the running answer." : "A new, empty folder.", run: () => pick("own") }).node,
      row("all", "Whole computer", { path: COMPUTER, chosen: now.access === "all", note: own.fullAuto == null ? "Update Connect to change Full auto in this chat." : own.most === "all" && !own.fullAuto
        ? "To use Full auto in all chats, confirm Whole computer in the desktop app." : "Full auto is on by default. You can turn it off for this chat.",
        run: () => (granted >= 2 ? pick("all") : access.askThere(device, "access", "all")) }).node,
      ...(own.wanted === "all" ? todo(at, "access") : []));
    if (connect.systemOf(connect.devices().find(item => item.id === device)?.platform) === "mac") {
      list.push(el("p", "place-hint", "macOS may show “node” when consens requests access to a folder. Other apps use node too. Only allow access if you expected this folder."));
    }
    if (own.status === "ready" && !own.most && !own.wanted) list.push(given(el("p", "place-hint", access.undecided(device))));
    return list;
  }

  const rows = () => [...menu.querySelectorAll(".place-row:not(:disabled), .place-copy, .place-branch")];

  function place() {
    if (menu.hasAttribute("data-sheet")) { menu.style.removeProperty("left"); menu.style.removeProperty("top"); return; }
    const from = button.getBoundingClientRect(), above = from.top - 12, below = window.innerHeight - from.bottom - 12;
    const up = below < Math.min(menu.scrollHeight, 420) && above > below;
    menu.style.maxHeight = `${Math.round(Math.min(up ? above : below, 520))}px`;
    // At the right end of the window it ends where its button ends.
    const left = from.left + menu.offsetWidth + 8 > window.innerWidth ? from.right - menu.offsetWidth : from.left;
    menu.style.left = `${Math.round(Math.max(8, left))}px`;
    menu.style.top = `${Math.round(up ? from.top - 6 - menu.offsetHeight : from.bottom + 6)}px`;
  }

  function draw() {
    const at = access.here();
    if (!at || !button.isConnected) { close(); return; }
    if (at.work) void access.askBranches(at.device, at.now.id);
    // Drawn anew only when something in it is new: under a finger nothing may be exchanged for the same.
    const { folders, asking, command, trouble, wanted, status, most, icons } = at.own;
    const state = JSON.stringify([at.device, at.chat, at.now, at.copy, at.work, at.auto, at.autoNote, at.has, folders, asking, at.own.local?.folder, command, trouble, wanted, status, most, icons]);
    if (state === drawn) return;
    drawn = state;
    const focused = document.activeElement?.closest?.("[data-key]")?.dataset.key, top = menu.scrollTop;
    for (const node of [...menu.children]) if (!node.matches(".sheet-grip, .sheet-end")) node.remove();
    const end = menu.querySelector(":scope > .sheet-end");
    for (const node of parts(at)) if (end) end.before(node); else menu.append(node);
    if (focused) menu.querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
    place();
    menu.scrollTop = top;
  }

  function open(from) {
    if (menu || !from || !access.here()) return;
    button = from;
    drawn = "";
    menu = el("div", "bookmark-menu place-menu");
    menu.id = "connectPlaceMenu";
    // Not a menu: hints, a line to copy and its button stand between the places.
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Chat works in");
    menu.tabIndex = -1;
    App.popover.register(menu, { close });
    App.popover.opened(menu, { trigger: button });
    App.popover.menuKeys(menu, { items: rows, close, opener: () => button });
    document.body.append(menu);
    button.setAttribute("aria-expanded", "true");
    draw();
    if (!menu) return;
    menu.focus({ preventScroll: true });
    (menu.querySelector('[aria-current]') || menu).scrollIntoView({ block: "nearest" });
  }

  function close({ focus = false } = {}) {
    if (!menu) return;
    const old = menu;
    menu = null;
    // Another one may open while this one fades.
    old.removeAttribute("id");
    button.setAttribute("aria-expanded", "false");
    App.popover.leave(old, () => { App.popover.unregister(old); old.remove(); });
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  connect.subscribe(() => { if (menu) draw(); });
  document.addEventListener("pointerdown", event => {
    if (menu && !menu.contains(event.target) && !button.contains(event.target)) close();
  }, { passive: true, capture: true });
  window.addEventListener("resize", () => { if (menu) place(); });

  App.connectPlace = Object.freeze({ open, close, toggle: from => (menu ? close() : open(from)) });
})();
