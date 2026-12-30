// =====================================================================
// project-rows.js
// App.projectRows: a project in the list of chats. Its chats have no rows of
// their own there: one row stands for all of them, says how many are at work
// or that something needs the person, and leads to the page of the project
// (tasks-button.js has the click). A search and the page All chats still show each chat, and
// a pinned one keeps its place.
//
//   place(list, { rowsOf, inbox, open, still })
//                  the rows of these projects: [{ node, group, time }]. `rowsOf`: the
//                  chats in it that are folded into the row, `open`: the row of the chat
//                  on the page, `still`: nothing may change its group now
//   held()         something waited in the last `place`
//   into(rows, own, inbox)  a group of the inbox with its projects among the chats
//   isRow(node)
//   options(id), label(button, name)  shared by the history row and the tile
//   hasRow(id), settled(id), setSettled(id, on, { keyboard }), swipe(row)
//
// chat-list.js draws the list and asks here.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const GROUP = Object.freeze({ needs: "you", done: "you", works: "running", waits: "running" });
  const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';

  const made = new Map();          // project -> its row and the parts that can change
  const placed = new Map();        // project -> {group, state, at}: where it stands since when
  let waits = false;

  // Settling a project is a choice about the history of this device.
  // Archiving its chats would also empty the project and hide its workers.
  // The kept list stands there before Firebase has named the account it is of.
  const keyOf = () => "consensio.settledProjects.v1." + (window.auth?.currentUser?.uid || App.authState?.uid || App.authState?.expecting || "");
  let owner, quiet;
  function records() {
    const key = keyOf();
    if (owner !== key) {
      owner = key;
      try { quiet = new Map(JSON.parse(localStorage.getItem(key) || "[]")); }
      catch (_) { quiet = new Map(); }
    }
    return quiet;
  }
  function save() {
    try {
      if (quiet.size) localStorage.setItem(owner, JSON.stringify([...quiet].slice(-200)));
      else localStorage.removeItem(owner);
    } catch (_) { /* This page still knows the choice. */ }
  }
  function settled(id, state = App.chatProjects.stateOf(id)) {
    const mark = records().get(id);
    if (!mark) return false;
    if (App.chatProjects.usedAt(id) <= mark.time && (!state || state === mark.state)) return true;
    quiet.delete(id);
    save();
    return false;
  }
  function setSettled(id, on, { keyboard = false } = {}) {
    if (!App.chatProjects.about(id)) return;
    const list = records(), key = owner, noticeKey = key + "." + id;
    // A row keeps the time of its message until a reload; the answer was saved later.
    const saved = App.chatProjects.chatsOf(id).map(chat => App.chatList.toTime(chat.timestamp) || 0);
    const mark = { time: Math.max(App.chatProjects.usedAt(id), ...saved), state: App.chatProjects.stateOf(id) };
    if (on) list.set(id, mark);
    else list.delete(id);
    save();
    if (App.sidebarGlide) App.sidebarGlide.run(() => App.chatList.sync(), { rows: true });
    else App.chatList.sync();
    if (!on) {
      App.toast?.({ key: noticeKey, message: "Project is back in history." });
      return;
    }
    const project = App.chatProjects.about(id);
    const art = Object.assign(document.createElement("span"), { className: "folder-art", innerHTML: App.chatProjects.folderGlyph() });
    art.setAttribute("aria-hidden", "true");
    App.connectFolders?.decorate(art, project.folder?.device || "", project.folder?.id || "");
    const notice = App.toast?.({
      key: noticeKey, heading: project.name, mark: art,
      message: "Off your history, still in Projects",
      undo() {
        if (keyOf() === key && records().get(id) === mark) setSettled(id, false);
      },
    });
    if (keyboard) notice?.focusAction?.();
  }
  window.addEventListener("storage", event => {
    if (event.key !== keyOf()) return;
    owner = null;
    App.chatList?.sync();
  });

  function swipe(row) {
    const id = row.dataset.project, ownerAtStart = keyOf();
    return [{ action: "settle", label: "Settle", path: "M4 12l5 5L20 6", full: true, run() {
      // The animation can outlive the account or the row.
      if (keyOf() === ownerAtStart && made.get(id)?.node === row) setSettled(id, true);
    } }];
  }

  function options(id) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "project-options" });
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18.5" cy="12" r="1.5"/></svg>';
    button.addEventListener("click", event => {
      event.stopPropagation();
      App.projectMenu.open(button, id, { overview: true, keyboard: event.detail === 0 });
    });
    return button;
  }
  function label(button, name) {
    const text = App.t("Project options: {name}", { name });
    if (button.getAttribute("aria-label") !== text) button.setAttribute("aria-label", text);
  }

  function make(id) {
    const node = Object.assign(document.createElement("div"), { className: "project-row" });
    const open = Object.assign(document.createElement("button"), { type: "button", className: "project-row-open" });
    const menu = options(id);
    const [art, name, detail, kind, words, sign] = ["folder-art", "project-row-name", "project-row-detail", "project-row-kind", "chat-state", "chat-sign"].map(part => Object.assign(document.createElement("span"), { className: part }));
    // The person's own words, and the app's in the page's language already.
    for (const part of [name, detail]) part.dataset.i18nSkip = "";
    name.translate = false;
    art.innerHTML = App.chatProjects.folderGlyph();
    art.setAttribute("aria-hidden", "true");
    sign.setAttribute("aria-hidden", "true");
    detail.append(kind, words);
    open.append(art, name, detail, sign);
    node.append(open, menu);
    node.dataset.project = id;
    const parts = { node, art, name, kind, words, sign, menu, state: null };
    made.set(id, parts);
    return parts;
  }
  const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  // The project chat only waits for its tasks while they work, so it is not counted with them (project-page.js lists()).
  // A pinned chat has a row of its own and still counts here, as it does for the state.
  function wordsOf(id, state) {
    if (state === "needs") return App.t("Needs you");
    if (state === "done") return App.t("Done");
    if (state !== "works" && state !== "waits") return "";
    let working = 0, waiting = 0, leads = 0;
    const lead = App.chatProjects.leadOf(id)?.id;
    for (const chat of App.chatProjects.chatsOf(id)) {
      const state = App.chatProjects.nowOf(chat.id, App.chatProjects.standing(chat.id).state);
      if (["queued", "later", "away"].includes(state)) waiting++;
      else if (state === "running" && chat.id === lead) leads++;
      else if (state === "running") working++;
    }
    if (!working && !waiting) working = leads;
    if (state === "waits" && !waiting) return App.t("Waiting");
    if (!waiting && working <= 1) return App.t("Working");
    if (!working && waiting === 1) return App.t("Waiting");
    return [
      working === 1 ? App.t("1 working") : working && App.t("{count} working", { count: App.format.number(working) }),
      waiting === 1 ? App.t("1 waiting") : waiting && App.t("{count} waiting", { count: App.format.number(waiting) }),
    ].filter(Boolean).join(" · ");
  }

  function dress(parts, project, state, around) {
    const { node, art, name, kind, words, sign } = parts;
    App.connectFolders?.decorate(art, project.folder?.device || "", project.folder?.id || "");
    say(name, [project.name, project.hint].filter(Boolean).join(" · "));
    label(parts.menu, name.textContent);
    // A folder's icon can be any favicon. Its type stays when "Done" is read.
    say(kind, App.t("Project"));
    say(words, wordsOf(project.id, state));
    if (node.classList.contains("is-around") !== around) node.classList.toggle("is-around", around);
    if (parts.state === state) return;
    parts.state = node.dataset.state = state;
    sign.hidden = !state || state === "waits";
    sign.classList.toggle("spinner", state === "works");
    sign.innerHTML = state === "done" ? TICK : state === "needs" ? "<i></i>" : "";
  }

  function place(list, { rowsOf, inbox, open, still }) {
    waits = false;
    const here = new Set(), found = [];
    for (const project of list) {
      const rows = rowsOf(project.id);
      if (!rows.length) continue;
      const state = App.chatProjects.stateOf(project.id), around = rows.includes(open), before = placed.get(project.id);
      if (settled(project.id, state)) continue;
      here.add(project.id);
      const time = Math.max(...rows.map(row => Number(row.dataset.listTime) || 0));
      let group = inbox ? GROUP[state] || "" : "";
      // What is read keeps its place until the person goes on.
      if (!group && around && before?.group === "you") group = "you";
      if (before && before.group !== group && still) { waits = true; group = before.group; }
      if (before?.group !== group || before.state !== state) placed.set(project.id, { group, state, at: time });
      const parts = made.get(project.id) || make(project.id);
      dress(parts, project, state, around);
      found.push({ node: parts.node, group, time });
    }
    for (const id of placed.keys()) if (!here.has(id)) placed.delete(id);
    for (const [id, { node }] of made) if (!here.has(id)) { node.remove(); made.delete(id); }
    return found;
  }

  function into(rows, own, inbox) {
    const all = [...rows];
    for (const { node } of own) {
      const { state, at } = placed.get(node.dataset.project), urgent = ["needs", "works", "waits"].includes(state);
      const next = all.findIndex(one => {
        const stands = isRow(one) ? null : inbox.placeOf(one);
        return stands && (stands.first === urgent ? stands.at < at : urgent);
      });
      all.splice(next < 0 ? all.length : next, 0, node);
    }
    return all;
  }
  const isRow = node => node.classList?.contains("project-row") === true;

  App.projectRows = Object.freeze({ place, into, isRow, held: () => waits, options, label, hasRow: id => made.has(id), settled, setSettled, swipe });
})();
