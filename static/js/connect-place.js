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

  const branches = new Map();
  // Asked while the menu is open. `undefined` until it is known, null for a folder without Git: its chats get a copy.
  async function askBranches(id, folder) {
    const key = `${id}/${folder}`, had = branches.get(key);
    if (!connect.devices().find(item => item.id === id)?.worktrees || !folder || access.of(id)?.key.state !== "allowed" || (had && Date.now() - had.at < 20_000)) return;
    const asked = { at: Date.now(), found: had?.found, failed: false };
    branches.set(key, asked);
    try {
      const { branches: raw } = await connect.ask(id, "POST", `/access/folders/${folder}/branches`, {}, { sign: true });
      const name = value => typeof value === "string" && value.length > 0 && value.length <= 200;
      asked.found = raw && Array.isArray(raw.names) ? { current: name(raw.current) ? raw.current : "", first: name(raw.first) ? raw.first : name(raw.current) ? raw.current : "", names: raw.names.filter(name).slice(0, 1000) } : null;
    } catch (_) { asked.failed = true; }
    if (branches.get(key) === asked) connect.changed();
  }

  // The three ways a new chat can work in its folder. Without Git, or before that is known, one of its own is a copy.
  const WAYS = ({ branches }) => [
    { mode: "auto", name: "Choose automatically" },
    { mode: "project", name: "In the project folder" },
    { mode: "apart", name: branches !== null ? "In a worktree of its own" : "In a copy of its own" },
  ];

  // What a new worktree can begin with, what it begins with by itself first.
  const starts = ({ branches: { first, current, names } }) => [...new Set([first, current, ...names])].filter(Boolean);

  // The branch a new worktree begins with, as the server has it by then.
  function begins(work) {
    const box = el("label", "place-base", "Begins with"), select = el("select", "place-branch");
    select.dataset.key = "base";
    for (const name of starts(work)) select.append(given(Object.assign(el("option", "", name), { value: name })));
    select.value = work.base || work.branches.first;
    select.addEventListener("change", () => access.setBase(select.value));
    box.append(select);
    return box;
  }

  // The same in the iPhone app's own menus (native-chat.js). They close with
  // the pick, so what the computer waits for is said beside it.
  function nativeRow() {
    const { here, askThere, waiting, placeOf, choose, setCopy, setWork, setBase, shown, setAuto: switchAuto } = access;
    const at = here();
    if (!at) return null;
    const { device: id, chat, own, now, has, granted, copy, auto, work } = at;
    if (work) void askBranches(id, now.id);
    const tell = async (what, wanted) => {
      await askThere(id, what, wanted);
      const words = waiting(id, what);
      if (words) App.toast?.({ message: words });
    };
    const folders = granted < 1 ? [] : own.folders.map(folder => ({ title: folder.name, identity: ["access", folder.id], detail: folder.gone ? t("No longer there") : placeOf(own.folders, folder),
      disabled: folder.gone, checked: now.access === "folder" && now.id === folder.id, run: () => choose("folder", folder) }));
    const level = (name, access) => ({ title: t(name), identity: ["access", access], checked: now.access === access,
      ...(access === "own" && own.fullAuto != null ? { detail: t("Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files.") } : {}),
      ...(access === "all" && granted < 2 ? { detail: t("Confirm it on {computer}.", { computer: connect.deviceName(id) }), run: () => tell("access", access) } : { run: () => choose(access) }) });
    const switches = [...(copy === null ? [] : [{ title: t("In a copy of its own"), identity: ["access", "copy"], checked: copy, run: () => setCopy(!copy) }]),
      ...(auto === null ? [] : [{ title: t("Full Auto"), identity: ["access", "auto"], checked: auto, run: () => switchAuto(!auto, { say: true }) }])];
    const ways = !work ? [] : [...WAYS(work).map(({ mode, name }) => ({ title: t(name), identity: ["access", "work", mode], checked: work.mode === mode, run: () => setWork(mode) })),
      ...(work.mode === "apart" && work.branches && starts(work).length > 1 ? [{ title: t("Begins with {branch}", { branch: work.base || work.branches.first }), identity: ["access", "base"], children: starts(work).slice(0, 200)
        .map(name => ({ title: name, identity: ["access", "base", name], checked: name === (work.base || work.branches.first), run: () => setBase(name) })) }] : [])];
    if (!own.fullAuto && own.accessWindow) switches.push({ title: t("Set up Full Auto"), identity: ["access", "setup"], run: () => tell("access") });
    if (projectChat(at) && now.id && now.access !== "own" && own.fullAuto != null) {
      const on = own.originals.includes(now.id);
      switches.push({ title: t("Allow direct changes"), identity: ["access", "original"], checked: on, run: () => original(at, !on) });
    }
    if (at.fixed) return { title: "Full Auto", symbol: "folder", children: switches };
    const said = shown();
    return { title: auto === null ? t("Folder") : "Full Auto", symbol: "folder", detail: said?.words, children: [
      ...(chat && own.folders.some(folder => folder.id !== has?.id) && folders.length ? [{ title: t("Another folder starts a new chat."), disabled: true }] : []), ...folders,
      granted < 1 ? { title: t("Choose a folder"), identity: ["access", "folder"], detail: t("Confirm it on {computer}.", { computer: connect.deviceName(id) }), run: () => tell("access", "folder") }
        : { title: t("You choose new folders on {computer}.", { computer: connect.deviceName(id) }), disabled: true },
      { section: true, children: [level("New folder", "own"), level("Whole computer", "all")] },
      ...(ways.length ? [{ section: true, children: ways }] : []),
      ...(switches.length ? [{ section: true, children: switches }] : [])] };
  }

  const projectChat = ({ chat }) => chat ? App.chatProjects?.handsOut?.(chat) : App.chatProjects?.leads?.() || access.coordinates?.();

  // The rights of the project chat itself end at its own tools. Its tasks run commands as any other chat does.
  function projectNote(at) {
    if (!projectChat(at)) return at.autoNote;
    const { plan, own } = at;
    const reads = plan === "claude" && own.commands?.claude?.folder === "contained"
      ? "Claude can run commands here in a sandbox."
      : plan === "chatgpt"
        ? "ChatGPT can read known text files here. Web search uses cached results. Commands, folder searches and Git history are unavailable."
        : "This project chat can read known files. It cannot run commands here.";
    return [t(reads), t("With Full Auto, tasks run commands without asking. These can delete files even outside a task’s own copy, including the originals, and send data over the internet. The project chat can send data over the internet without asking too.")].join(" ");
  }

  async function original({ device, now }, on) {
    if (on && (!await access.ready(device) || !await App.confirm({
      title: t("Allow tasks to change {folder} directly?", { folder: now.name }),
      body: t("Tasks can change and delete original files, and the project chat can assign work to existing chats there. Without Git, consens applies compatible changes from new copies automatically until you turn this off under +."),
      confirmLabel: t("Allow direct changes"), cancelLabel: t("Cancel"), neutral: true,
    }))) return;
    try {
      await connect.ask(device, "POST", `/access/folders/${now.id}/original`, { on, consent: 2 }, { sign: on });
      await access.refresh(device, { force: true });
    } catch (error) { App.toast?.({ message: access.unreached(device, error), tone: "error" }); }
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
      for (const { mode, name } of WAYS(work)) list.push(row(`work:${mode}`, name, { path: { auto: FORK, project: FOLDER, apart: BRANCH }[mode], note: notes[mode], chosen: work.mode === mode, run: () => access.setWork(mode) }).node);
      if (work.mode === "apart" && work.branches && starts(work).length > 1) list.push(begins(work));
      else if (work.mode === "apart" && work.failed) list.push(el("p", "place-hint", work.wish ? t("The branches could not be loaded. It begins with {branch}.", { branch: work.wish }) : "The branches could not be loaded. It begins with the main one."));
    }
    if (copy !== null) {
      switches.push(toggle("copy", "In a copy of its own", copy, { path: "M9.5 8.5h9A1.5 1.5 0 0 1 20 10v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 19v-9a1.5 1.5 0 0 1 1.5-1.5zM16 5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16",
        note: "The folder stays as it is until you take the changes over.", run: () => access.setCopy(!copy) }));
    }
    if (auto !== null) switches.unshift(toggle("auto", "Full Auto", auto, { path: AUTO, note: projectNote(at), run: () => access.setAuto(!auto) }));
    if (own.fullAuto != null) {
      if (!own.fullAuto) {
        switches.push(row("setup", "Set up Full Auto", { path: COMPUTER, disabled: !own.accessWindow,
          note: own.accessWindow ? "Confirm once on this computer for all chats and scheduled tasks." : "To set Full Auto for all chats, open consens on a computer with a display.",
          run: () => access.askThere(device, "access") }).node);
        if (!own.wanted) switches.push(...todo(at, "access"));
      }
      if (projectChat(at) && now.id && now.access !== "own") {
        const on = own.originals.includes(now.id);
        switches.push(toggle("original", "Allow direct changes", on, { note: "Allow tasks to work in the original project folder when needed.", run: () => original(at, !on) }));
      }
      for (const service of services(chat)) {
        switches.push(row("stop:" + service.id, t("Stop {service}", { service: service.title }), { raw: true, note: "Still running in this chat.", run: async () => {
          try { await App.connectProjects.stop(chat, service.id); draw(); }
          catch (error) { App.toast?.({ message: access.unreached(device, error) }); }
        } }).node);
      }
      if (at.fixed) return switches;
      list.unshift(...switches, divider());
    } else if (switches.length) list.push(divider(), ...switches);
    const running = chat && window.isRunActive?.(), lower = level => running && (has?.access === "all" || (has?.access === "folder" && level === "own"));
    list.push(divider(),
      row("own", "New folder", { path: NONE, chosen: now.access === "own", note: lower("own") ? "Ends the running answer." : own.fullAuto == null ? "A new, empty folder." : "Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files.", run: () => pick("own") }).node,
      row("all", "Whole computer", { path: COMPUTER, chosen: now.access === "all", note: own.fullAuto == null ? "Update Connect to change Full Auto in this chat." : own.fullAuto ? "Full Auto is on by default. You can turn it off for this chat." : "Full Auto for this computer is off.",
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

  const services = chat => (chat && App.connectProjects?.of?.(chat) || []).filter(item => item.state !== "ended");

  function draw() {
    const at = access.here();
    if (!at || !button.isConnected) { close(); return; }
    if (at.work) void askBranches(at.device, at.now.id);
    // Drawn anew only when something in it is new: under a finger nothing may be exchanged for the same.
    const { folders, asking, command, trouble, wanted, status, most, icons } = at.own;
    const state = JSON.stringify([at.device, at.chat, at.now, at.copy, at.work, at.auto, at.autoNote, at.plan, at.fixed, at.own.fullAuto, at.own.accessWindow, at.own.originals, services(at.chat), at.has, folders, asking, at.own.local?.folder, command, trouble, wanted, status, most, icons]);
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
    (menu.querySelector('[data-key="auto"]') || menu.querySelector('[aria-current]') || menu).scrollIntoView({ block: "nearest" });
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

  App.connectPlace = Object.freeze({ open, close, nativeRow, askBranches, starts, ways: WAYS,
    branch: (id, folder) => branches.get(`${id}/${folder}`), reset: () => branches.clear(), toggle: from => (menu ? close() : open(from)) });
})();
