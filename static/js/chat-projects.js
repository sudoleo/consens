// =====================================================================
// chat-projects.js
// App.chatProjects: the projects of the sidebar, named groups of chats. Two
// kinds stand in one list and look and behave alike: those the person made
// (app/services/chat_projects.py) and the folders on the user's computers in
// which a chat works (connect-folders.js). Which one a chat stands in is said
// on its row (chat-about.js). The row "Projects" above the list
// (index.html #sidebarProjects) opens a menu of them; a click there looks into
// one: the list then shows its chats alone, below its name (`viewed`,
// chat-list.js), and its page opens (project-page.js), to which the name leads
// back. This module keeps the projects and does what is done with
// them: look into one, start a new chat in it, and for the person's own make
// (that menu or a chat's "Move to project"), rename, delete with Undo, move a
// chat in or out. A folder is the computer's: it can only be taken out of the
// menu, and it is never filled from here, for a chat that has begun keeps the
// folder it works in.
//
// A deleted project takes none of its chats along.
//
// A chat on the user's own computer has no entry at consens. Which project it
// stands in is kept there by its bare id (`placed`), so it stays there while
// the computer is off and once it is connected anew.
//
// Exports: window.App.chatProjects
//   renew(list, {placed})  the list as another tab or device left it
//   placedElsewhere(chat, project)  the same of a computer's chat, by its bare id
//   adopt(list, {placed})  the first page's projects (firebase.js), and where
//                        the chats of the user's computers stand
//   placeOf(id)          the project a computer's chat stands in, or null
//   guiding(id)          the project whose instructions that chat follows, or
//                        a new one that starts in a project; null for none
//   guide(ids)           brings those instructions to planned tasks on the
//                        computers (plan-project.js follow)
//   absent()             ids of computers' chats that open projects lack
//   file(ids, projectId) puts chats of computers there at consens; resolves
//                        with {done, failed} as Sets, throws for a lost project
//   join(id, projectId)  a chat that just began on a computer
//   left(id)             it was deleted
//   ordered()            the person's own projects, newest first
//   arrange(list, chats) both kinds with their rows, as the list just found them
//   viewed(), look(id)   the project the list looks into, or null for all chats
//   known(id), nameOf(id), isOpen(id)
//   hasInstructions(id), setInstructions(id, on), request(method, path, body),
//   lost(id, error)      for project-instructions.js; lost: the server no
//                        longer has the project, so it goes here too
//   rowFor(project), emptyRowFor(project)   what stands above the chats of the
//                        project the list looks into, and in place of none
//   folderGlyph()        the sign of a project without an icon
//   dressFolders()       the folders' own icons came (folder-icons.js)
//   showPicker({menu, button, row, ids, keyboard, close, onMove})
//                        the chat menu's "Move to project" (firebase.js)
//   pickFor(button, ids, {keyboard, onMove}), closePicker()
//                        the same list in a menu of its own (chat-select.js)
//   move(bookmarkIds, projectId, {keyboard})   one chat or several, in (an id)
//                        or out (null), with Undo
//   armed(), arm(id), disarm()   the project a new chat starts in
//   about(id), chatsOf(id)       one of either kind {id, name, hint, folder}, and its chats, the last used first
//   leadOf(id), canLead(id)      its project chat, the one that hands out tasks (docs/connect.md "Koordinierender
//                        Chat"), or null; the computer on which one could begin, or null
//   newChat(id), startLead(id), leads()   a new chat there, one that becomes the project chat with its first
//                        message, and whether the next message is that one
//   placed(), usedAt(id) all of it, for the next start (kept-chats.js)
//   settle()             sends every deletion still offering its Undo;
//                        resolves once each was sent (performLogout)
//   reset()              logout
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const UNDO_MS = 5000;
  const NAME_CHARS = 80;

  const FOLDER = "M3.5 7.5a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.6.8l.9 1.2H18.5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z";
  const ICONS = Object.freeze({
    move: FOLDER,
    add: FOLDER + "M12 10.5v5M9.5 13h5",
    remove: FOLDER + "M9.5 13h5",
    check: "M5 12.5l4.5 4.5L19 7.5",
    newChat: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M17.4 3.6a1.8 1.8 0 0 1 2.6 2.6L11.6 14.6 8 16l1.4-3.6Z",
    rename: "M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4",
    delete: "M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12",
    out: "M4 4.5l15.5 15.5M9.9 6.2a9.6 9.6 0 0 1 2.1-.2c5 0 8 4.2 8.8 6a14 14 0 0 1-2.4 3.2M6.6 8a13.6 13.6 0 0 0-3.4 4c.8 1.8 3.8 6 8.8 6a9.4 9.4 0 0 0 4-.9M10 10.4a2.6 2.6 0 0 0 3.6 3.7",
    plus: "M12 5.5v13M5.5 12h13",
    back: "M14.5 6 8.5 12l6 6",
    stop: "M7.5 5.5h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z",
  });
  const drawn = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  function pressable(name) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = name;
    return button;
  }
  const MENU_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';

  let projects = [];               // as the server keeps them: oldest first
  let placed = new Map();          // a computer's chat, by its bare id -> project id
  const filing = new Map();        // the same, for what is on its way to the server
  let heard = false;               // the server has named the projects
  let folders = new Map();         // key -> a folder on a computer, as connect-folders.js names it
  const used = new Map();          // id -> when a project was last used
  let looking = null;              // id of the project the list looks into
  const loaded = new Set();        // projects whose chats came since the list loaded
  const loading = new Map();       // id -> promise of its chats
  const pendingDeletes = new Map(); // id -> {project, notice, members}
  const rows = new Map();          // id -> .chat-project
  const empties = new Map();       // id -> .chat-project-empty
  let armedId = null;
  let armedLead = null;            // the same for the one that becomes the project chat
  let following = null;
  let members = new Map();         // id -> the rows of its chats, as the list found them
  let offered = false;             // somebody is signed in, so the projects have their entry
  let quietNewChat = false;
  let openMenu = null;

  // ---- State ---------------------------------------------------------------

  function isFolder(id) {
    return /^[0-9a-f]+\/[0-9a-f]{12}$/.test(id);
  }
  function clean(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : []).filter(project => project && typeof project.id === "string"
      && typeof project.name === "string" && project.name && !seen.has(project.id) && seen.add(project.id))
      .map(project => ({ id: project.id, name: project.name, created_at: project.created_at || "",
        instructions: project.instructions === true }));
  }

  function find(id) {
    return projects.find(project => project.id === id) || null;
  }
  function known(id) {
    return Boolean(id) && Boolean(find(id)) && !pendingDeletes.has(id);
  }
  function nameOf(id) {
    return find(id)?.name || "";
  }
  const isOpen = id => Boolean(id) && viewed() === id;
  function hasInstructions(id) {
    return find(id)?.instructions === true;
  }
  function setInstructions(id, on) {
    const project = find(id);
    if (!project || project.instructions === on) return;
    project.instructions = on;
    sync();
  }
  function ordered() {
    return projects.filter(project => !pendingDeletes.has(project.id)).reverse();
  }

  // ---- Both kinds, and the one the list looks into -----------------------------

  function arrange(list, chats) {
    folders = new Map(list.filter(project => project.folder).map(project => [project.id, project]));
    members = chats;
    for (const { id, created_at } of list) {
      const newest = (chats.get(id) || []).reduce((time, row) => Math.max(time, Number(row.dataset.listTime) || 0), 0);
      used.set(id, Math.max(used.get(id) || 0, newest, App.chatList?.toTime?.(created_at) || 0));
    }
    const entry = document.getElementById("sidebarProjects");
    const none = !list.length && !offered;
    if (entry && entry.hidden !== none) entry.hidden = none;
    window.dispatchEvent(new CustomEvent("consensio:projects"));
  }

  // The project whose page is open: its older chats come as well, though the list shows all chats beside it.
  let paged = null;
  function bring(id) {
    paged = id;
    return known(id) ? fetchChats(id) : Promise.resolve();
  }
  const viewed = () => (known(looking) || folders.has(looking) ? looking : null);
  function look(id, { keyboard = false } = {}) {
    const next = known(id) || folders.has(id) ? id : null;
    if (next === viewed()) return;
    looking = next;
    sync();
    const scroller = document.querySelector(".sidebar-content");
    if (scroller) scroller.scrollTop = 0;
    if (!App.motion?.reduced?.()) document.getElementById("bookmarksContainer")?.animate?.([{ opacity: 0 }, { opacity: 1 }],
      { duration: App.motion?.ms?.("state") ?? 200, easing: App.motion?.ease?.("out") ?? "ease-out" });
    if (next && !folders.has(next)) fetchChats(next);
    if (keyboard) (next ? rows.get(next)?.querySelector(".chat-project-toggle") : document.getElementById("sidebarProjects"))?.focus({ preventScroll: true });
  }

  // Its page, which also says what the list beside it shows (project-page.js).
  function enter(id, { keyboard = false } = {}) {
    if (window.innerWidth < 1100 && document.querySelector(".sidebar.active")) document.getElementById("sidebarToggleInner")?.click();
    App.watch?.openProject?.(id, { focus: keyboard });
  }

  function about(id) {
    const project = folders.get(id) || (known(id) ? find(id) : null);
    return project && { id, name: project.name, hint: project.hint || "", folder: project.folder || null };
  }
  function chatsOf(id) {
    const metas = new Map((window.bookmarksData || []).map(item => [item?.id, item]));
    return (members.get(id) || []).map(row => metas.get(row.dataset.id)).filter(Boolean)
      .sort((one, other) => String(other.timestamp || "").localeCompare(String(one.timestamp || "")));
  }

  function metaOf(bookmarkId) {
    return (window.bookmarksData || []).find(item => item?.id === bookmarkId) || null;
  }
  function membersOf(id) {
    return (window.bookmarksData || []).filter(item => item?.project_id === id);
  }
  function sync() {
    App.chatList?.sync?.();
  }

  // ---- Chats on the user's computers ---------------------------------------

  const bare = id => App.connect?.chat?.(id)?.chat || "";
  const placeFor = id => placed.get(bare(id)) || null;
  function put(entry, projectId) {
    entry.project_id = projectId;
    const chat = bare(entry.id);
    if (!chat) return;
    if (projectId) placed.set(chat, projectId);
    else placed.delete(chat);
  }
  // Chats the project in sight lacks: they stand further down in the lists of the computers.
  function absent() {
    const here = new Set((window.bookmarksData || []).map(item => bare(item?.id)));
    return [...placed].filter(([chat, project]) => [viewed(), paged].includes(project) && !here.has(chat)).map(([chat]) => chat);
  }
  async function file(ids, projectId) {
    const outcome = { done: new Set(), failed: new Set() };
    for (let start = 0; start < ids.length; start += 100) {
      const chunk = ids.slice(start, start + 100);
      chunk.forEach(id => filing.set(bare(id), projectId));
      try {
        await call("POST", "/projects/plan-chats", { chats: chunk.map(bare), project_id: projectId });
        chunk.forEach(id => outcome.done.add(id));
        // Of a planned task no message brings the project's instructions.
        if (App.connect?.devices?.().some(device => device.plans)) guide(chunk);
      } catch (error) {
        if (error.stale || gone(error)) throw error;
        console.warn("Filing chats failed:", error);
        outcome.why = error.status === 409 ? error.detail : "";
        chunk.forEach(id => outcome.failed.add(id));
      } finally {
        chunk.forEach(id => filing.delete(bare(id)));
      }
    }
    return outcome;
  }
  // Nobody waits for it: when it cannot be loaded, the next change brings it along.
  async function guide(ids) {
    if (await (App.later?.load("plan-project", { quiet: true }) ?? true)) await App.planProject?.follow(ids);
  }
  // The chat began a moment ago: it stands in its project from its first row on.
  async function join(id, projectId) {
    if (!bare(id) || !known(projectId)) return;
    const entry = metaOf(id) || { id };
    put(entry, projectId);
    sync();
    const failed = await file([id], projectId).then(outcome => outcome.failed.size > 0, error => !error.stale && !lost(projectId, error));
    if (!failed) return;
    put(metaOf(id) || entry, null);
    sync();
    popup("This chat couldn’t be moved. Try again.");
  }
  function left(id) {
    if (placed.delete(bare(id))) file([id], null).catch(() => {});
  }

  function cssValue(value) {
    return window.CSS?.escape ? window.CSS.escape(String(value)) : String(value).replace(/["\\]/g, "\\$&");
  }

  // ---- Requests ------------------------------------------------------------

  function stale(user, generation) {
    return window.auth?.currentUser !== user || App.authState?.generation !== generation;
  }

  async function call(method, path, body) {
    const user = window.auth?.currentUser;
    if (!user) throw Object.assign(new Error("Authentication required"), { stale: true });
    const generation = App.authState?.generation;
    const token = await user.getIdToken(false);
    if (stale(user, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
    const changes = method !== "GET" && path.startsWith("/projects");
    if (changes) changing += 1;
    let response, data;
    try {
      response = await fetch(path, {
        method,
        headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body), keepalive: path === "/projects/plan-chats" } : {}),
      });
      data = await response.json().catch(() => ({}));
    } finally {
      // After whoever asked has taken the answer over.
      if (changes) setTimeout(() => { changing -= 1; if (renewed) renew(renewed); });
    }
    if (stale(user, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
    if (!response.ok) {
      // main.py's refusal ({error, code}); the sentence comes in the reader's language.
      const refusal = App.errorFields(data);
      throw Object.assign(new Error(refusal.error || `Request failed (${response.status})`),
        { status: response.status, detail: refusal.error || "", code: String(refusal.code || "") });
    }
    return data;
  }

  function popup(text) {
    App.showPopup?.(text);
  }

  // The server no longer has it (another tab deleted it): it goes here too.
  function forget(id) {
    projects = projects.filter(project => project.id !== id);
    used.delete(id);
    if ([armedId, armedLead].includes(id)) disarm();
    sync();
  }
  function gone(error) {
    return error?.status === 404 && error.code === "project_not_found";
  }
  function lost(id, error) {
    if (!gone(error)) return false;
    forget(id);
    popup("That project no longer exists.");
    return true;
  }

  // ---- Rows (chat-list.js places them) ---------------------------------------

  const folderGlyph = () => `<svg class="chat-project-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${FOLDER}"/></svg>`;

  // Words the page's translation must leave alone: a name is the person's own,
  // a project called "Settings" stays so.
  function wordNode(name) {
    const node = document.createElement("span");
    node.className = name;
    node.translate = false;
    node.setAttribute("data-i18n-skip", "");
    return node;
  }
  const calledOf = project => (project.hint ? `${project.name} · ${project.hint}` : project.name);

  function rowFor(project) {
    let node = rows.get(project.id);
    if (!node) {
      node = document.createElement("div");
      node.className = "chat-project";
      node.dataset.place = project.id;
      if (project.folder) node.classList.add("connect-folder");
      else node.dataset.projectId = project.id;
      const art = document.createElement("span");
      art.className = "folder-art";
      art.innerHTML = folderGlyph();
      const back = pressable("chat-project-back");
      back.innerHTML = drawn(ICONS.back);
      back.title = "All chats";
      back.setAttribute("aria-label", "All chats");
      const toggle = pressable("chat-project-toggle");
      const name = wordNode("chat-project-name");
      name.setAttribute("data-tooltip-overflow", "");
      toggle.append(name);
      const start = pressable("chat-project-new");
      start.innerHTML = drawn(ICONS.newChat);
      start.title = "New chat";
      const more = pressable("bookmark-menu-button");
      more.innerHTML = MENU_ICON;
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.title = "More";
      node.append(back, art, toggle, start, more);
      rows.set(project.id, node);
    }
    if (project.folder) App.connectFolders?.decorate(node.querySelector(".folder-art"), project.folder.device, project.folder.id);
    const name = node.querySelector(".chat-project-name");
    let hint = node.querySelector(".chat-project-hint");
    if (name.textContent !== project.name || (hint?.textContent || "") !== (project.hint || "")) {
      name.textContent = project.name;
      if (project.hint && !hint) name.after(hint = wordNode("chat-project-hint"));
      if (project.hint) hint.textContent = project.hint; else hint?.remove();
      node.querySelector(".chat-project-toggle").setAttribute("aria-label", App.t("{name}. Project page", { name: calledOf(project) }));
      node.querySelector(".chat-project-new").setAttribute("aria-label", App.t("New chat in {name}", { name: calledOf(project) }));
      node.querySelector(".bookmark-menu-button")
        .setAttribute("aria-label", App.t("Project options: {name}", { name: calledOf(project) }));
    }
    return node;
  }
  function dressFolders() {
    for (const { id, folder } of folders.values()) {
      const node = rows.get(id);
      if (node) App.connectFolders.decorate(node.querySelector(".folder-art"), folder.device, folder.id);
    }
    App.chatAbout?.dressIcons();
  }

  function emptyRowFor(project) {
    let node = empties.get(project.id);
    if (!node) {
      node = pressable("chat-project-empty");
      node.dataset.projectId = project.id;
      node.textContent = "New chat";
      empties.set(project.id, node);
    }
    const label = App.t("New chat in {name}", { name: project.name });
    if (node.getAttribute("aria-label") !== label) node.setAttribute("aria-label", label);
    return node;
  }

  // The chats of a project of either kind.
  function rowsIn(id) {
    return [...document.querySelectorAll("#bookmarksContainer > .bookmark")].filter(row => App.connectFolders?.ofRow(row)?.key === id);
  }

  // ---- Chats of a project --------------------------------------------------

  function fetchChats(id, { quietly = false } = {}) {
    if (loaded.has(id)) return Promise.resolve();
    if (loading.has(id)) return loading.get(id);
    App.connectChats?.bring();
    const request = call("GET", `/projects/${encodeURIComponent(id)}/bookmarks`).then(data => {
      loaded.add(id);
      const items = data.bookmarks || [];
      if (!items.length) return;
      const here = new Set((window.bookmarksData || []).map(item => item?.id));
      App.bookmarkUi?.addListRows?.(items);
      // Not from a page of the list: one of them may be older than all that came so far (chat-list.js).
      for (const { id: chat } of items) {
        const row = here.has(chat) ? null : document.querySelector(`#bookmarksContainer > .bookmark[data-id="${cssValue(chat)}"]`);
        if (row) row.dataset.beyond = "";
      }
      sync();
    }).catch(error => {
      if (error.stale) return;
      if (gone(error)) { if (quietly) forget(id); else lost(id, error); return; }
      console.warn("Project chats failed:", error);
      if (!quietly) popup("This project’s chats couldn’t be loaded. Try again.");
    }).finally(() => loading.delete(id));
    loading.set(id, request);
    return request;
  }

  // The first page brings the projects.
  // `kept`: the projects as this browser saw them last, before anybody can ask.
  function adopt(list, { kept = false, placed: chats = null } = {}) {
    projects = clean(list);
    offered = true;
    // As this browser kept it: a project's newest chat may not be in the list yet.
    if (kept) list?.forEach(project => { if (Number(project?.used)) used.set(project.id, Number(project.used)); });
    replace(chats || {});
    loaded.clear();
    if (kept) return Promise.resolve();
    heard = true;
    App.connectChats?.bring();
    if (placed.size) guide();
    for (const id of new Set([looking, paged])) if (known(id)) fetchChats(id, { quietly: true });
    return Promise.resolve();
  }

  // The projects as another tab or device left them (account-line.js). What
  // this page is changing itself comes first.
  let changing = 0;
  let renewed = null;
  function renew(list, { placed: chats = null } = {}) {
    if (chats) { heard = true; replace(chats); }
    renewed = changing ? list : null;
    if (changing) return;
    const before = JSON.stringify(projects);
    projects = clean(list).filter(project => find(project.id) || !pendingDeletes.has(project.id))
      .map(project => Object.assign(find(project.id) || {}, project));
    if (JSON.stringify(projects) === before) return;
    projects.forEach(project => { if (rows.has(project.id)) rowFor(project); });
    sync();
    syncHero();
  }
  // Where the server says the chats of the computers stand. One this page is
  // filing right now stands where it goes.
  function replace(chats) {
    placed = new Map([...Object.entries(chats), ...filing].filter(([, project]) => project));
    (window.bookmarksData || []).forEach(item => { if (bare(item?.id)) item.project_id = placeFor(item.id); });
  }
  function placedElsewhere(chat, projectId) {
    if (filing.has(chat) || (placed.get(chat) || null) === (projectId || null)) return;
    const entry = (window.bookmarksData || []).find(item => bare(item?.id) === chat);
    if (entry) put(entry, projectId || null);
    else if (projectId) placed.set(chat, projectId);
    else placed.delete(chat);
    sync();
    // It may be too old for the list this page has.
    if (projectId && !entry) App.connectChats?.bring();
  }

  // ---- Moving a chat ---------------------------------------------------------

  function placeOf(entry) {
    return known(entry.project_id) ? entry.project_id : null;
  }

  // A chat of either side by its row's id, also one too old for this page's list.
  const standsIn = id => placeFor(id) || placeOf(metaOf(id) || {});
  // Resolves with the ids the server did not move, and why if it said so.
  function guiding(chatId) {
    const id = chatId ? standsIn(chatId) : armedId;
    return id && hasInstructions(id) ? id : null;
  }

  async function sendMove(ids, projectId) {
    if (ids.length > 1) return App.chatSelect.send("move", ids, projectId);
    if (bare(ids[0])) return file(ids, projectId);
    await call("PATCH", `/bookmarks/${encodeURIComponent(ids[0])}/project`, { project_id: projectId });
    return { failed: new Set() };
  }

  async function move(bookmarkIds, projectId, { keyboard = false, undo = true } = {}) {
    const entries = [].concat(bookmarkIds).map(metaOf).filter(entry => entry && placeOf(entry) !== projectId);
    if (!entries.length || !window.auth?.currentUser) return false;
    const before = new Map(entries.map(entry => [entry.id, placeOf(entry)]));
    const apply = (list, place) => {
      list.forEach(entry => put(entry, place(entry)));
      sync();
    };
    apply(entries, () => projectId);
    let failed, why = "";
    const settled = App.bookmarkUi?.changing?.(entries.map(entry => entry.id));
    try {
      ({ failed, why = "" } = await sendMove(entries.map(entry => entry.id), projectId));
    } catch (error) {
      if (error.stale) return false;
      failed = new Set(before.keys());
      if (projectId && lost(projectId, error)) {
        apply(entries, entry => before.get(entry.id));
        return false;
      }
    } finally {
      settled?.();
    }
    const moved = entries.filter(entry => !failed.has(entry.id));
    if (failed.size) {
      apply(entries.filter(entry => failed.has(entry.id)), entry => before.get(entry.id));
      popup(why || (entries.length === 1 ? "This chat couldn’t be moved. Try again."
        : moved.length ? "Some chats couldn’t be moved. Try again." : "These chats couldn’t be moved. Try again."));
    }
    if (!moved.length || failed.size || !undo || !App.undoNotice?.show) return moved.length > 0;
    const sources = [...new Set(before.values())];
    const text = moved.length > 1
      ? (projectId ? App.t("{n} chats moved to {name}", { n: moved.length, name: nameOf(projectId) })
        : App.t("{n} chats removed from their project", { n: moved.length }))
      : projectId ? App.t("Moved to {name}", { name: nameOf(projectId) })
        : App.t("Removed from {name}", { name: nameOf(sources[0]) });
    const bookmarkId = moved[0].id;
    const notice = App.undoNotice.show({
      text,
      actionLabel: "Undo",
      duration: UNDO_MS,
      onAction() {
        // Each chat back to where it was.
        sources.forEach(source => move(moved.map(entry => entry.id).filter(id => before.get(id) === source),
          source, { undo: false }));
        if (keyboard) {
          document.querySelector(`#bookmarksContainer .bookmark[data-id="${cssValue(bookmarkId)}"] .bookmark-menu-button`)
            ?.focus({ preventScroll: true });
        }
      },
    });
    if (keyboard) notice?.focusAction?.();
    return true;
  }

  async function create(name) {
    const data = await call("POST", "/projects", { name });
    const project = clean([data.project])[0];
    if (!project) throw new Error("No project came back");
    projects.push(project);
    // A new project holds only what moves into it here: nothing to fetch.
    loaded.add(project.id);
    return project;
  }
  function createFailed(error) {
    if (error.stale) return;
    console.warn("Project create failed:", error);
    popup(error.status === 409 && error.detail ? error.detail : "The project couldn’t be created. Try again.");
  }

  // ---- The picker in the chat menu ---------------------------------------------
  // Not a submenu: one popover is open at a time and a phone has no hover.
  // "Move to project" fills the same menu with the projects instead.

  function menuItem(icon, label, { role = "menuitem", checked = null, content = false } = {}) {
    const item = pressable("bookmark-menu-item");
    item.setAttribute("role", role);
    item.tabIndex = -1;
    item.innerHTML = drawn(icon);
    const text = document.createElement("span");
    text.textContent = label;
    if (content) text.setAttribute("data-i18n-skip", "");
    item.append(text);
    if (checked !== null) {
      item.setAttribute("aria-checked", String(checked));
      item.insertAdjacentHTML("beforeend",
        `<svg class="bookmark-menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS.check}"/></svg>`);
    }
    return item;
  }

  function place(menu, button) {
    const bounds = button.getBoundingClientRect();
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const below = bounds.bottom + 4 + height <= window.innerHeight - 8;
    menu.style.left = `${Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = `${below ? bounds.bottom + 4 : Math.max(8, bounds.top - 4 - height)}px`;
    menu.classList.toggle("opens-up", !below);
  }

  // "New project" becomes a field in its place: Enter gives the name to `make`,
  // Escape gives the item back, or closes a menu that has nothing else (`only`).
  function newProjectItem({ menu, button, close, only, make }) {
    const item = menuItem(ICONS.add, "New project");
    item.addEventListener("click", event => {
      event.stopPropagation();
      const field = document.createElement("div");
      field.className = "bookmark-menu-field";
      field.innerHTML = drawn(ICONS.add);
      const input = nameField("");
      input.className = "";
      field.append(input);
      item.replaceWith(field);
      place(menu, button);
      input.focus({ preventScroll: true });
      input.addEventListener("keydown", key => {
        if (App.isComposingKey(key) || ["ArrowUp", "ArrowDown", "Home", "End"].includes(key.key)) { key.stopPropagation(); return; }
        if (key.key === "Escape") {
          key.preventDefault();
          key.stopPropagation();
          if (only) { close({ focus: true }); return; }
          field.replaceWith(item);
          place(menu, button);
          item.focus({ preventScroll: true });
          return;
        }
        if (key.key !== "Enter") return;
        key.preventDefault();
        key.stopPropagation();
        const name = input.value.replace(/\s+/g, " ").trim();
        if (!name) return;
        close({ focus: true });
        make(name);
      });
    });
    return item;
  }

  function showPicker({ menu, button, row, ids, keyboard = false, close, onMove = null }) {
    const metas = (ids || []).map(metaOf).filter(Boolean);
    if (!menu || !metas.length) return;
    const places = new Set(metas.map(placeOf));
    // The project all of them stand in already.
    const current = places.size === 1 ? [...places][0] : null;
    const chosen = metas.map(meta => meta.id);
    const moveTo = (projectId, options) => {
      onMove?.();
      return move(chosen, projectId, options);
    };
    const choices = ordered();
    menu.classList.add("is-project-picker");
    menu.setAttribute("aria-label", "Move to project");
    const parts = [];
    if (choices.length) {
      const list = document.createElement("div");
      list.className = "bookmark-menu-list";
      for (const project of choices) {
        const item = menuItem(ICONS.move, project.name, { role: "menuitemradio", checked: project.id === current, content: true });
        item.addEventListener("click", event => {
          event.stopPropagation();
          close({ focus: true });
          if (project.id !== current) moveTo(project.id, { keyboard: keyboard || event.detail === 0 });
        });
        list.append(item);
      }
      const divider = document.createElement("div");
      divider.className = "bookmark-menu-divider";
      divider.setAttribute("role", "separator");
      parts.push(list, divider);
    }
    const fresh = newProjectItem({ menu, button, close, only: !choices.length, make(name) {
      const chatRow = row?.isConnected ? row : null;
      chatRow?.classList.add("is-loading");
      create(name).then(project => moveTo(project.id, { keyboard })).catch(createFailed)
        .finally(() => chatRow?.classList.remove("is-loading"));
    } });
    parts.push(fresh);
    // One chat has this in its own menu.
    if (metas.length > 1 && [...places].some(Boolean)) {
      const out = menuItem(ICONS.remove, "Remove from project");
      out.addEventListener("click", event => {
        event.stopPropagation();
        close({ focus: true });
        moveTo(null, { keyboard: keyboard || event.detail === 0 });
      });
      parts.push(out);
    }
    menu.replaceChildren(...parts);

    place(menu, button);
    if (!choices.length) { fresh.click(); return; }
    const items = [...menu.querySelectorAll(".bookmark-menu-item")];
    (items.find(item => item.getAttribute("aria-checked") === "true") || items[0])?.focus({ preventScroll: true });
  }

  // ---- A project's own menu ------------------------------------------------------

  function closeMenu({ focus = false } = {}) {
    if (!openMenu) return;
    const { menu, button, node } = openMenu;
    openMenu = null;
    if (App.popover) {
      App.popover.leave(menu, () => {
        App.popover.unregister(menu);
        menu.remove();
      });
    } else menu.remove();
    button.setAttribute("aria-expanded", "false");
    node.classList.remove("has-menu");
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  function openAt(button, node, label) {
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "bookmark-menu";
    menu.setAttribute("role", "menu");
    if (label) menu.setAttribute("aria-label", label);
    App.popover?.register(menu, { close: () => closeMenu() });
    App.popover?.opened(menu, { trigger: button });
    App.popover?.menuKeys?.(menu, { close: options => closeMenu(options), opener: button });
    document.body.append(menu);
    button.setAttribute("aria-expanded", "true");
    openMenu = { menu, button, node };
    return menu;
  }

  // The picker without a chat's menu around it.
  function pickFor(button, ids, { keyboard = false, onMove = null } = {}) {
    if (openMenu?.button === button) { closeMenu(); return; }
    const menu = openAt(button, button);
    showPicker({ menu, button, ids, keyboard, close: options => closeMenu(options), onMove });
  }

  // Every project of both kinds, the last used first: a click looks into it.
  function showProjects(button, { keyboard = false } = {}) {
    if (openMenu?.button === button) { closeMenu(); return; }
    const menu = openAt(button, button, App.t("Projects"));
    menu.classList.add("is-project-picker");
    const list = document.createElement("div");
    list.className = "bookmark-menu-list";
    const known = [...ordered(), ...folders.values()].sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0));
    for (const project of known) {
      const item = menuItem(ICONS.move, calledOf(project), { role: "menuitemradio", checked: project.id === (document.body.classList.contains("is-project-view") ? paged : viewed()), content: true });
      const art = document.createElement("span");
      art.className = "folder-art";
      art.innerHTML = folderGlyph();
      item.firstChild.replaceWith(art);
      if (project.folder) App.connectFolders?.decorate(art, project.folder.device, project.folder.id);
      item.addEventListener("click", event => {
        event.stopPropagation();
        closeMenu();
        enter(project.id, { keyboard: keyboard || event.detail === 0 });
      });
      list.append(item);
    }
    const divider = document.createElement("div");
    divider.className = "bookmark-menu-divider";
    divider.setAttribute("role", "separator");
    menu.append(list, divider, newProjectItem({ menu, button, close: options => closeMenu(options), only: false,
      make: name => create(name).then(project => enter(project.id, { keyboard: true })).catch(createFailed) }));
    place(menu, button);
    const items = [...menu.querySelectorAll(".bookmark-menu-item")];
    menu.tabIndex = -1;
    if (keyboard) (items.find(item => item.getAttribute("aria-checked") === "true") || items[0]).focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
  }

  // `at`: from the project's page. There it also says where the folder lies (`place`), and `stop` halts everything in it.
  function showMenu(button, { keyboard = false, at = null, place: lies = "", stop = null } = {}) {
    if (openMenu?.button === button) { closeMenu(); return; }
    const node = at ? button : button.closest(".chat-project");
    const id = at || node?.dataset.place;
    const folder = folders.get(id);
    if (!known(id) && !folder) return;
    const menu = openAt(button, node, App.t("Project options: {name}", { name: folder ? calledOf(folder) : nameOf(id) }));
    // What a folder is called and what lies in it is the computer's.
    const entries = [["new", ICONS.newChat, "New chat"], ...(folder ? [] : [["instructions", App.projectInstructions?.icon, "Instructions"], ["rename", ICONS.rename, "Rename"]]),
      ...(stop ? [["stop", ICONS.stop, "Stop all"]] : []), folder ? ["out", ICONS.out, "Hide project"] : ["delete", ICONS.delete, "Delete project"]];
    if (lies) {
      const words = wordNode("bookmark-menu-note");
      words.textContent = lies;
      menu.append(words);
    }
    for (const [action, icon, label] of entries) {
      const item = menuItem(icon, label);
      item.dataset.action = action;
      if (action === "delete") item.classList.add("is-destructive");
      menu.append(item);
    }
    place(menu, button);
    node.classList.add("has-menu");
    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      const fromKeys = keyboard || event.detail === 0;
      closeMenu();
      if (item.dataset.action === "new") { if (at) look(id); newChatIn(id); }
      else if (item.dataset.action === "stop") stop();
      else if (item.dataset.action === "out") takeOut(id, { keyboard: fromKeys });
      else if (item.dataset.action === "instructions") App.projectInstructions?.open(id, { opener: button });
      else if (item.dataset.action === "rename") startRename(id, at && { node: button.closest(".project-head"), name: document.getElementById("projectPageTitle") });
      else if (item.dataset.action === "delete") remove(id, { keyboard: fromKeys });
    });
    menu.tabIndex = -1;
    const items = [...menu.querySelectorAll(".bookmark-menu-item")];
    if (keyboard) items[0]?.focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
  }

  document.addEventListener("pointerdown", event => {
    if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) closeMenu();
  }, true);
  window.addEventListener("resize", () => closeMenu(), { passive: true });
  document.addEventListener("scroll", event => {
    if (openMenu && event.target instanceof Element && event.target.contains(openMenu.node)) closeMenu();
  }, { passive: true, capture: true });

  // ---- Naming ------------------------------------------

  function nameField(value) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "bookmark-rename-input";
    input.value = value;
    input.maxLength = NAME_CHARS;
    input.placeholder = "Project name";
    input.setAttribute("aria-label", "Project name");
    input.setAttribute("enterkeyhint", "done");
    input.autocomplete = "off";
    input.spellcheck = false;
    return input;
  }

  // Enter or leaving it ends the field (save), Escape keeps what was there.
  function onFinish(input, finish) {
    let finished = false;
    const end = save => {
      if (finished) return;
      finished = true;
      finish(save, input.value.replace(/\s+/g, " ").trim());
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (App.isComposingKey(event)) return;
      if (event.key === "Enter") { event.preventDefault(); end(true); }
      else if (event.key === "Escape") { event.preventDefault(); end(false); }
    });
    input.addEventListener("blur", () => end(true));
  }

  // In its row of the list, or on its page (`there`: the head and the name in it).
  function startRename(id, there = null) {
    const node = there?.node || rows.get(id);
    const project = find(id);
    if (!node || !project || node.classList.contains("is-renaming")) return;
    const toggleButton = there?.name || node.querySelector(".chat-project-toggle");
    const input = nameField(project.name);
    const named = () => { rowFor(project); syncHero(); if (there) App.projectPage?.render(); };
    node.classList.add("is-renaming");
    toggleButton.after(input);
    input.focus({ preventScroll: true });
    input.select();
    onFinish(input, async (save, name) => {
      input.remove();
      node.classList.remove("is-renaming");
      if (document.activeElement === document.body || !document.activeElement) toggleButton.focus({ preventScroll: true });
      if (!save || !name || name === project.name) return;
      const previous = project.name;
      project.name = name;
      named();
      try {
        const data = await call("PATCH", `/projects/${encodeURIComponent(id)}`, { name });
        if (data.project?.name) project.name = data.project.name;
      } catch (error) {
        if (error.stale) return;
        if (lost(id, error)) return;
        project.name = previous;
        popup("This project couldn’t be renamed. Try again.");
      }
      named();
    });
  }

  // ---- Deleting, with Undo -----------------------------------------------------------

  function remove(id, { keyboard = false } = {}) {
    const project = find(id);
    if (!project || pendingDeletes.has(id)) return;
    if ([armedId, armedLead].includes(id)) disarm();
    const empty = loaded.has(id) && !membersOf(id).length;
    const entry = { project, promise: null }, inIt = viewed() === id;
    pendingDeletes.set(id, entry);
    sync();
    if (!App.undoNotice?.show) { entry.promise = send(id, entry); return; }
    entry.notice = App.undoNotice.show({
      text: empty ? "Project deleted" : "Project deleted. Its chats stay.",
      actionLabel: "Undo",
      duration: UNDO_MS,
      onAction() {
        pendingDeletes.delete(id);
        sync();
        if (inIt) look(id, { keyboard });
      },
      onExpire() {
        entry.promise = send(id, entry);
      },
    });
    if (keyboard) entry.notice?.focusAction?.();
  }

  // A folder goes out of the menu and nothing else happens to it or its chats.
  function takeOut(id, { keyboard = false } = {}) {
    const project = folders.get(id);
    if (!project) return;
    if (armedLead === id) disarm();
    App.connectFolders.takeOut(id, rowsIn(id));
    sync();
    const notice = App.undoNotice?.show?.({
      text: App.t("{name} is hidden until a new chat starts there. Its chats stay.", { name: project.name }),
      actionLabel: "Undo",
      duration: UNDO_MS,
      onAction() {
        App.connectFolders.bringBack(id);
        sync();
        look(id, { keyboard });
      },
    });
    if (keyboard) notice?.focusAction?.();
  }

  async function send(id, entry) {
    const members = membersOf(id);
    const chats = [...placed].filter(([, project]) => project === id);
    members.forEach(meta => { meta.project_id = null; });
    chats.forEach(([chat]) => placed.delete(chat));
    projects = projects.filter(project => project.id !== id);
    pendingDeletes.delete(id);
    rows.delete(id);
    empties.delete(id);
    sync();
    try {
      await call("DELETE", `/projects/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error.stale || gone(error)) return;
      console.warn("Project delete failed:", error);
      projects.push(entry.project);
      chats.forEach(([chat]) => placed.set(chat, id));
      members.forEach(meta => { meta.project_id = id; });
      sync();
      popup("This project couldn’t be deleted. Try again.");
    }
  }

  function settleDeletes() {
    const entries = [...pendingDeletes.values()];
    entries.forEach(entry => entry.notice?.settle?.());
    return Promise.allSettled(entries.map(entry => entry.promise).filter(Boolean));
  }
  window.addEventListener("consensio:run-registry-change", event => {
    if (event.detail?.type === "created" && pendingDeletes.size) settleDeletes();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && pendingDeletes.size) settleDeletes();
  });

  // ---- A new chat in a project ---------------------------------------------------
  // "New chat" of a project starts a new chat as the sidebar's own button
  // does and remembers the project: the chat's first message carries it
  // (agent-chat.js), so the chat is filed there even if this tab closes.

  function syncHero() {
    const name = document.getElementById("heroProjectName");
    const text = about(armedLead || armedId)?.name || "";
    if (name && name.textContent !== text) name.textContent = text;
    // The field's words (agent-chat.js).
    App.agentChat?.syncComposer?.();
  }

  // ---- The project chat ------------------------------------------------------------
  // It hands the tasks to chats of their own (connect/coordinate.mjs). A chat is it from its first message on, and only
  // where the next one goes to a plan on a computer that knows of it, and there into a folder. Until then the new chat
  // is an ordinary one of the project.

  const leadOf = id => chatsOf(id).find(entry => entry.coordinates === true) || null;
  const deviceOf = id => (App.connect?.devices?.() || []).find(device => device.id === id && device.online && device.coordinates) || null;
  function canLead(id) {
    const folder = about(id)?.folder;
    if (folder) return deviceOf(folder.device);
    const last = App.connect?.chat?.(newestThere(id))?.device;
    return deviceOf(last) || (known(id) && (App.connect?.devices?.() || []).find(device => deviceOf(device.id))) || null;
  }
  function leads() {
    // One is enough: beside it a new chat is an ordinary one.
    const next = armedLead && !leadOf(armedLead) && App.connectAccess?.next?.();
    return Boolean(next && (next.asks || (next.id && next.access !== "own")) && deviceOf(next.device));
  }
  // Nobody asked for it (project-page.js), so no window opens and no setting changes: model and folder hold for this
  // one chat.
  function startLead(id) {
    const device = canLead(id);
    newChatIn(id, { only: true });
    if (!device) return;
    if (!about(id).folder) {
      App.connectFolders?.pick(device.id, { only: true });
      App.connectAccess?.unsure(device.id);
    }
    if (App.temporaryChat?.armed?.()) App.temporaryChat.arm?.(false);
    armedLead = id;
    document.body.classList.add("project-armed");
    syncHero();
    // Another model or folder can make it an ordinary chat, and back.
    following ||= App.connect.subscribe(() => { if (armedLead) syncHero(); }) || true;
  }

  const newestThere = id => membersOf(id).filter(entry => bare(entry.id))
    .sort((one, other) => String(other.timestamp || "").localeCompare(String(one.timestamp || "")))[0]?.id || null;

  function arm(id) {
    if (!known(id)) return;
    armedId = id;
    if (App.temporaryChat?.armed?.()) App.temporaryChat.arm?.(false);
    document.body.classList.add("project-armed");
    App.connectAccess?.along(newestThere(id));
    syncHero();
    sync();
  }

  function disarm() {
    // Also what a folder's page put in without such a mark.
    App.connectAccess?.along(null);
    App.agentChat?.suggest?.(null);
    if (!armedId && !armedLead) return;
    armedId = armedLead = null;
    document.body.classList.remove("project-armed");
    syncHero();
    sync();
  }

  function newChatIn(id, { only = false } = {}) {
    disarm();
    const folder = folders.get(id);
    if (folder) {
      quietNewChat = true;
      try { App.connectFolders.start(folder.folder, { only }); } finally { quietNewChat = false; }
      sync();
      return;
    }
    if (!known(id)) return;
    quietNewChat = true;
    try {
      document.getElementById("newRunButton")?.click();
    } finally {
      quietNewChat = false;
    }
    arm(id);
  }

  // The sidebar's own "New chat" begins in the project in sight, else in none.
  document.addEventListener("click", event => {
    if (quietNewChat || !event.target.closest?.("#newRunButton")) return;
    disarm();
    const id = viewed();
    if (!id) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    newChatIn(id);
  }, true);
  // Opening another chat leaves the new one; a temporary chat is in no project.
  window.addEventListener("consensio:run-registry-change", event => {
    if (["visible", "saved-view"].includes(event.detail?.type)) disarm();
    // Its answers show the tasks (order-tasks.js), which must not push them down later.
    if (event.detail?.type === "opening" && metaOf(App.runRegistry.opening())?.coordinates) App.later?.load("tasks", { quiet: true });
  });
  window.addEventListener("consensio:temporary-chat", event => {
    if (event.detail?.armed) disarm();
  });

  // Which row holds the keyboard's focus is said on the row, as on a chat's (chat-settle.js).
  document.addEventListener("focusin", event => {
    const node = event.target.closest?.("#bookmarksContainer .chat-project");
    if (node && !event.target.matches("input")) node.toggleAttribute("data-keys", event.target.matches(":focus-visible"));
  });
  document.addEventListener("focusout", event => {
    const node = event.target.closest?.("#bookmarksContainer .chat-project");
    if (node && !node.contains(event.relatedTarget)) node.removeAttribute("data-keys");
  });

  // ---- The list's own clicks -----------------------------------------------------------

  document.addEventListener("click", event => {
    const entry = event.target.closest?.("#sidebarProjects");
    if (entry) { showProjects(entry, { keyboard: event.detail === 0 }); return; }
    const container = document.getElementById("bookmarksContainer");
    if (!container?.contains(event.target)) return;
    const empty = event.target.closest(".chat-project-empty");
    if (empty) { newChatIn(empty.dataset.projectId); return; }
    const node = event.target.closest(".chat-project");
    if (!node?.dataset.place || node.classList.contains("is-renaming")) return;
    if (event.target.closest(".chat-project-new")) { newChatIn(node.dataset.place); return; }
    const options = event.target.closest(".bookmark-menu-button");
    if (options) {
      event.stopPropagation();
      if (openMenu?.button === options) closeMenu();
      else showMenu(options, { keyboard: event.detail === 0 });
      return;
    }
    if (event.target.closest(".chat-project-back")) look(null, { keyboard: event.detail === 0 });
    else enter(node.dataset.place, { keyboard: event.detail === 0 });
  });

  // The computers are gone from this browser, and with them what it knew of their folders.
  function forgetFolders() {
    for (const id of [...rows.keys(), ...used.keys()]) if (isFolder(id)) [rows, used].forEach(kept => kept.delete(id));
    folders.clear();
  }

  function reset() {
    settleDeletes();
    closeMenu();
    looking = paged = null;
    offered = false;
    members = new Map();
    used.clear();
    projects = [];
    placed = new Map();
    filing.clear();
    heard = false;
    loaded.clear();
    loading.clear();
    pendingDeletes.clear();
    rows.clear();
    empties.clear();
    disarm();
    App.projectInstructions?.reset();
  }

  App.chatProjects = Object.freeze({
    adopt, renew, placedElsewhere, hasChats: id => loaded.has(id), ordered, known, nameOf, isOpen, viewed, look, bring, hasInstructions, setInstructions, request: call, lost, rowFor, emptyRowFor, folderGlyph, arrange, dressFolders, forgetFolders, usedAt: id => used.get(id) || 0,
    handsOut: id => metaOf(id)?.coordinates === true, placeOf: placeFor, standsIn, guiding, guide, placed: () => Object.fromEntries(placed), absent, file, join, left, heard: () => heard,
    showPicker, pickFor, closePicker: closeMenu, move, armed: () => armedId, about, chatsOf, leadOf, canLead, newChat: newChatIn, menu: (button, id, options) => showMenu(button, { ...options, at: id }), startLead, leads, arm, disarm, settle: settleDeletes, reset, icons: ICONS,
  });
})();
