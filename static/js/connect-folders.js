// App.connectFolders: the folders on the user's computers in which chats work,
// and the projects that were begun in them (docs/connect.md, "Projekte in
// einem Ordner"). A folder is only the place: a project is there as soon as it
// has a project chat in it, and it holds that chat and what it gave to others.
// This module knows which folder a chat works in, what a folder is called
// beside others, and what a new chat in it needs; chat-about.js says it on the
// chat's row, projects-page.js has a tile for a project.
//
// Which folder it is comes with the chat from its computer; until that
// answers, from what this browser kept beside the chat (connect-chats.js), so
// no chat changes its place once the computer is there.
//
//   ofRow(row), of(chat)   { key, id, name, device, place } or null
//   places(rows, taken)    the folders these rows work in:
//                          { id: key, name, hint, folder, rows }. `taken`: names
//                          the account's own projects have
//   projects(places, metas)  those with a project, `rows` only what belongs to it
//   start(folder)          a new chat with this folder picked
//   pick(device)           a model of this computer's plans for the next message
//   takeOut(key, rows), bringBack(key)
//                          out of the list until a chat begins in it; nothing
//                          happens on the computer
//   pin(key, at), pinnedAt(key)
//                          since when it stands in the sidebar, 0 for not. Only
//                          here: consens does not learn of a folder
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const OUT_KEY = "consensio.hiddenFolders.v1", PIN_KEY = "consensio.pinnedFolders.v1";
  const FOLDER = /^[0-9a-f]{12}$/;

  const kept = new Map();   // chat id -> {id, name, place} as this browser kept it
  let twins = new Set();    // folders that share their name with another on the same computer
  const out = readOut();    // key -> {at, chats}: taken out then, with these chats in it

  let pins = readPins();    // key -> when it was pinned

  function readPins() {
    try {
      return new Map(Object.entries(JSON.parse(localStorage.getItem(PIN_KEY) || "{}") || {}).filter(([, at]) => Number(at) > 0));
    } catch (_) { return new Map(); }
  }
  function pin(key, at) {
    if (at) pins.set(key, at);
    else pins.delete(key);
    savePins();
  }
  function savePins() {
    try {
      if (pins.size) localStorage.setItem(PIN_KEY, JSON.stringify(Object.fromEntries(pins)));
      else localStorage.removeItem(PIN_KEY);
    } catch (_) { /* this page keeps it */ }
  }
  // Another tab pinned one.
  window.addEventListener("storage", event => {
    if (event.key !== PIN_KEY) return;
    pins = readPins();
    App.chatList?.sync?.();
  });

  function readOut() {
    try {
      const saved = JSON.parse(localStorage.getItem(OUT_KEY) || "{}");
      return new Map(Object.entries(saved || {}).filter(([, item]) => Array.isArray(item?.chats)));
    } catch (_) { return new Map(); }
  }
  function saveOut() {
    try {
      if (out.size) localStorage.setItem(OUT_KEY, JSON.stringify(Object.fromEntries([...out].slice(-50))));
      else localStorage.removeItem(OUT_KEY);
    } catch (_) { /* this page keeps it */ }
  }

  function known(device, own) {
    const listed = App.connectAccess?.of(device)?.folders?.find(item => item.id === own.id);
    // A renamed folder has its new name in every chat.
    const name = listed?.name || own.name;
    return name ? { key: `${device}/${own.id}`, id: own.id, name, device, place: listed?.place || own.place || "",
      ...(!listed && own.access === "all" ? { located: true } : {}) } : null;
  }

  function of(chat) {
    const device = App.connect?.chat?.(chat)?.device;
    if (!device) return null;
    const said = App.connect.project(chat);
    const own = said ? (said.access !== "own" && said.id ? { ...kept.get(chat), id: said.id, name: said.name, access: said.access } : null) : kept.get(chat);
    return own ? known(device, own) : null;
  }

  // The computer gives the chat its id before it accepts the first message.
  // Until then its row knows the chosen folder (run-view.js).
  function ofRow(row) {
    const { id, planDevice, folderId, folderName } = row.dataset;
    if (folderId && (!App.connect?.chat?.(id) || App.connectAccess?.beginning?.(id))) {
      return known(planDevice, { id: folderId, name: folderName });
    }
    return of(id);
  }

  function keep(chat, folder) {
    if (!FOLDER.test(folder?.id) || typeof folder.name !== "string" || !folder.name) return;
    kept.set(chat, { id: folder.id, name: folder.name.slice(0, 200), ...(typeof folder.place === "string" ? { place: folder.place.slice(0, 200) } : {}) });
  }

  // What the list keeps of a chat's folder for the next visit. Where it lies only for one of two equal names.
  function toKeep(chat) {
    const folder = of(chat);
    return folder && { id: folder.id, name: folder.name, ...(folder.place && twins.has(folder.key) ? { place: folder.place } : {}) };
  }

  const timeOf = row => Number(row.dataset.listTime) || 0;

  function places(rows, taken = []) {
    const found = new Map();
    for (const row of rows) {
      const folder = ofRow(row);
      if (!folder) continue;
      if (!found.has(folder.key)) found.set(folder.key, { id: folder.key, name: folder.name, hint: "", folder, rows: [] });
      found.get(folder.key).rows.push(row);
    }
    const list = [...found.values()], lower = name => name.toLowerCase();
    twins = new Set();
    for (const project of list) {
      const { id, name, folder } = project;
      const alike = list.filter(other => other !== project && lower(other.name) === lower(name));
      if (alike.some(other => other.folder.device === folder.device)) twins.add(id);
      const elsewhere = alike.some(other => other.folder.device !== folder.device) || taken.some(own => lower(own) === lower(name));
      project.hint = [elsewhere && App.connect.deviceName(folder.device), twins.has(id) && folder.place].filter(Boolean).join(" · ");
    }
    return list;
  }

  // A chat that only works in the folder, a planned run among them, is no part of the project.
  function projects(list, metas) {
    const leads = row => metas.get(row.dataset.id)?.coordinates === true, belongs = row => leads(row) || Boolean(metas.get(row.dataset.id)?.task);
    return list.filter(place => place.rows.some(leads)).map(place => ({ ...place, rows: place.rows.filter(belongs) })).filter(project => {
      const gone = out.get(project.id);
      if (!gone) return true;
      if (!project.rows.some(row => timeOf(row) > gone.at && !gone.chats.includes(row.dataset.id))) return false;
      out.delete(project.id);
      saveOut();
      return true;
    });
  }

  function takeOut(key, rows) {
    out.set(key, { at: Date.now(), chats: rows.map(row => row.dataset.id).slice(0, 200) });
    saveOut();
  }
  function bringBack(key) {
    if (out.delete(key)) saveOut();
  }

  function decorate(host, device, id) {
    if (id && App.later?.ready("folder-icons") === false) App.later.load("folder-icons", { quiet: true });
    App.folderIcons?.decorate(host, device, id);
  }

  // The plan model that was picked last or else the first one of that computer that can answer.
  // `only`: it is no choice of the person's and holds for this one chat.
  function pick(device, { only = false } = {}) {
    const picked = App.connect.entry(App.agentChat?.pick?.());
    const model = picked?.device_id === device ? null : App.connect.firstReady(undefined, device) || App.connect.firstKnown(device);
    if (model) App.agentChat?.[only ? "suggest" : "choosePlan"]?.(model);
  }

  function start({ device, id, name, located }, { only = false } = {}) {
    // Asked in the new chat: what is picked there is not what the open one has.
    document.getElementById("newRunButton")?.click();
    pick(device, { only });
    if (only || located) App.connectAccess?.inside(device, { id, name, ...(located ? { located } : {}) });
    else App.connectAccess?.choose("folder", { id, name }, device);
  }

  App.connectFolders = Object.freeze({ of, ofRow, keep, toKeep, places, projects, start, pick, takeOut, bringBack, decorate, pin, pinnedAt: key => pins.get(key) || 0,
    clear() { App.folderIcons?.clear(); kept.clear(); out.clear(); saveOut(); pins.clear(); savePins(); App.chatProjects?.forgetFolders(); } });
})();
