// =====================================================================
// chat-projects.js
// App.chatProjects: the projects of the sidebar, named groups of chats. Two
// kinds stand in one list and look and behave alike: those the person made
// (app/services/chat_projects.py) and the folders on the user's computers in
// which a chat works (connect-folders.js). A project chat stands under its
// project and nowhere else; chat-list.js puts every row in its place, this
// module keeps the projects, draws their rows and does what is done with
// them: open and close, start a new chat in one, and for the person's own
// make (the heading, the phone's project menu or a chat's "Move to project"),
// rename, delete with Undo, move a chat in or out. A folder is the computer's:
// it can only be taken out of the list, and it is never filled from here, for
// a chat that has begun keeps the folder it works in.
//
// A deleted project takes none of its chats along: they go back under
// their dates. Nothing here counts or labels: a closed project is one row.
//
// A chat on the user's own computer has no entry at consens. Which project it
// stands in is kept there by its bare id (`placed`), so it stays there while
// the computer is off and once it is connected anew.
//
// Exports: window.App.chatProjects
//   renew(list, {placed})  the list as another tab or device left it
//   placedElsewhere(chat, project)  the same of a computer's chat, by its bare id
//   adopt(list, {placed})  the first page's projects (firebase.js), and where
//                        the chats of the user's computers stand; resolves
//                        once the open projects' chats are in, or soon after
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
//   arrange(list, {chats, news, fresh})
//                        both kinds as they stand, the last used first. A row
//                        never moves under the reader's eyes: only a `fresh`
//                        list, one that nobody has seen yet, is sorted anew
//   shown(list, {ids})   those in sight: the first six, and what the person
//                        just did something with
//   known(id), nameOf(id), isOpen(id)
//   hasInstructions(id), setInstructions(id, on), request(method, path, body),
//   lost(id, error)      for project-instructions.js; lost: the server no
//                        longer has the project, so it goes here too
//   rowFor(project), emptyRowFor(project), moreFor(project, all), moreProjects(),
//   heading(), syncToggle(node, state)
//   dressFolders()       the folders' own icons came (folder-icons.js)
//   showPicker({menu, button, row, ids, keyboard, close, onMove})
//                        the chat menu's "Move to project" (firebase.js)
//   pickFor(button, ids, {keyboard, onMove}), closePicker()
//                        the same list in a menu of its own (chat-select.js)
//   move(bookmarkIds, projectId, {keyboard})   one chat or several, in (an id)
//                        or out (null), with Undo
//   armed(), arm(id), disarm()   the project a new chat starts in
//   placed(), usedAt(id) all of it, for the next start (kept-chats.js)
//   settle()             sends every deletion still offering its Undo;
//                        resolves once each was sent (performLogout)
//   reset()              logout
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const OPEN_KEY = "projects_open";
  const CLOSED_KEY = "consensio.closedFolders.v1";
  const FOLDED_KEY = "consensio.projectsFolded.v1";
  // The chats of a project and the projects of the list that stand there by
  // themselves. One more than that is shown in place of a line that says so.
  // On a phone fewer chats, or the ones without a project are screens away.
  const newestOf = () => window.matchMedia?.("(max-width: 640px)")?.matches ? 3 : 5;
  const MOST = 6;
  // Folders that open by themselves the first time they are seen.
  const OPENED = 2;
  const UNDO_MS = 5000;
  // An open project is whole when the list first shows: its chats are asked
  // for with the first page, and the list waits for them this long at most.
  const FIRST_PAINT_WAIT_MS = 600;
  const FIRST_PAINT_PROJECTS = 3;
  // Rows that come or go on their own do so softly; past these the rest just
  // appear.
  const SOFT_ROWS = 16;
  const NAME_CHARS = 80;
  const DRAFT = "__draft";

  const FOLDER = "M3.5 7.5a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.6.8l.9 1.2H18.5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z";
  const FOLDER_OPEN = "M3.5 16.5v-9a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.6.8l.9 1.2h5.8a2 2 0 0 1 2 2v1M3.5 16.5l2.3-4.9a2 2 0 0 1 1.8-1.1h12.3a1.4 1.4 0 0 1 1.3 2l-2.2 4.9a2 2 0 0 1-1.8 1.1H5.5a2 2 0 0 1-2-2Z";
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
    more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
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
  const whole = new Set();         // projects that show every chat, not only the newest
  let wholeList = false;           // the list shows every project
  const called = new Set();        // projects below the first ones that stay in sight on this page
  let folders = new Map();         // key -> a folder on a computer, as connect-folders.js names it
  const used = new Map();          // id -> when a project was last used
  let stands = [];                 // ids as the projects stand
  let open = readIds(OPEN_KEY);    // ids of the open projects (this browser)
  // Folders the person closed: without a word on it a folder decides once by itself.
  let closed = new Set([...readIds(CLOSED_KEY)].filter(isFolder));
  const loaded = new Set();        // projects whose chats came this list load
  const loading = new Map();       // id -> promise of its chats
  const pendingDeletes = new Map(); // id -> {project, notice, members}
  const rows = new Map();          // id -> .chat-project
  const empties = new Map();       // id -> .chat-project-empty
  const mores = new Map();         // id -> "Show more" of a project with many chats
  let moreNode = null;             // the same of the list with many projects
  let headingNode = null;
  let draft = null;                // {node, input} while naming a new project
  let armedId = null;
  let quietNewChat = false;
  let openMenu = null;

  // ---- State ---------------------------------------------------------------

  function isFolder(id) {
    return /^[0-9a-f]+\/[0-9a-f]{12}$/.test(id);
  }
  function readIds(key) {
    try {
      const ids = JSON.parse(window.localStorage.getItem(key) || "[]");
      return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === "string") : []);
    } catch (_) {
      return new Set();
    }
  }
  function saveOpen() {
    try {
      window.localStorage.setItem(OPEN_KEY, JSON.stringify([...open]));
      if (closed.size) window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed].slice(-200)));
      else window.localStorage.removeItem(CLOSED_KEY);
    } catch (_) { /* this page keeps it */ }
  }
  function setOpen(id, on) {
    if (on) open.add(id); else open.delete(id);
    if (isFolder(id)) { if (on) closed.delete(id); else closed.add(id); }
    saveOpen();
  }
  function closeAll() {
    open.clear();
    saveOpen();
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
  function isOpen(id) {
    return open.has(id);
  }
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
    const list = projects.filter(project => !pendingDeletes.has(project.id)).reverse();
    return draft ? [{ id: DRAFT, name: draft.input.value, draft: true }, ...list] : list;
  }

  // ---- The order of both kinds, and how many of them are in sight ------------

  function arrange(list, { chats, news = [], fresh = false }) {
    folders = new Map(list.filter(project => project.folder).map(project => [project.id, project]));
    for (const project of list) {
      const rows = chats.get(project.id) || [];
      const newest = rows.reduce((time, row) => Math.max(time, Number(row.dataset.listTime) || 0), 0);
      used.set(project.id, Math.max(used.get(project.id) || 0, newest, App.chatList?.toTime?.(project.created_at) || 0));
      if (project.folder) decide(project.id, rows, newest);
    }
    const place = new Map(stands.map((id, index) => [id, index]));
    const later = (a, b) => used.get(b.id) - used.get(a.id);
    const known = fresh ? [] : list.filter(project => place.has(project.id) && !project.draft).sort((a, b) => place.get(a.id) - place.get(b.id));
    const rest = list.filter(project => !project.draft && !known.includes(project)).sort(later);
    // What is new comes in where its time has it, and nothing else moves for it.
    for (const project of rest) {
      const at = known.findIndex(other => used.get(other.id) < used.get(project.id));
      known.splice(at < 0 ? known.length : at, 0, project);
    }
    stands = known.map(project => project.id);
    if (fresh) called.clear();
    news.forEach(id => called.add(id));
    return [...list.filter(project => project.draft), ...known];
  }

  // The first time a folder is seen: open with a chat of today, as long as few are.
  function decide(id, rows, newest) {
    if (open.has(id) || closed.has(id) || !rows.length || App.inbox?.on()) return;
    const begunHere = rows.some(row => row.dataset.sentAt);
    const today = new Date(Date.now()).setHours(0, 0, 0, 0);
    setOpen(id, begunHere || (newest >= today && [...folders.keys()].filter(key => open.has(key)).length < OPENED));
  }

  function shown(list, { ids = [] } = {}) {
    ids.filter(Boolean).forEach(id => called.add(id));
    if (list.length <= MOST + 1) return { list, more: false };
    return { list: wholeList ? list : list.filter((project, index) => index < MOST || called.has(project.id)), more: true };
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
  function absent() {
    const here = new Set((window.bookmarksData || []).map(item => bare(item?.id)));
    return [...placed].filter(([chat, project]) => open.has(project) && known(project) && !here.has(chat)).map(([chat]) => chat);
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
    open.delete(id);
    saveOpen();
    if (armedId === id) disarm();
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

  function glyph() {
    return `<svg class="chat-project-glyph" viewBox="0 0 24 24" aria-hidden="true"><path class="when-closed" d="${FOLDER}"/><path class="when-open" d="${FOLDER_OPEN}"/></svg>`;
  }

  let folded = readIds(FOLDED_KEY).has("all");
  function setFolded(on) {
    folded = on;
    try {
      if (on) window.localStorage.setItem(FOLDED_KEY, '["all"]');
      else window.localStorage.removeItem(FOLDED_KEY);
    } catch (_) { /* this page keeps it */ }
  }
  function syncHeading(collapsed, searching) {
    const button = headingNode.querySelector(".projects-toggle");
    button.setAttribute("aria-expanded", String(!collapsed));
    button.disabled = searching;
  }

  function heading() {
    if (headingNode) return headingNode;
    headingNode = document.createElement("div");
    headingNode.className = "chat-list-heading chat-projects-heading";
    headingNode.dataset.group = "projects";
    const title = document.createElement("h3");
    const toggle = pressable("projects-toggle");
    const label = document.createElement("span");
    label.textContent = "Projects";
    toggle.append(label, chevron());
    toggle.addEventListener("click", () => glide(headingNode, () => { setFolded(!folded); sync(); }));
    title.append(toggle);
    const add = pressable("chat-projects-add sidebar-group-add");
    add.setAttribute("aria-label", "New project");
    add.setAttribute("data-tooltip", "New project");
    add.innerHTML = drawn(ICONS.plus);
    headingNode.append(title, add);
    return headingNode;
  }

  function chevron() {
    const arrow = document.createElement("span");
    arrow.className = "chevron";
    arrow.setAttribute("aria-hidden", "true");
    return arrow;
  }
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
    if (project.draft) return draft.node;
    let node = rows.get(project.id);
    if (!node) {
      node = document.createElement("div");
      node.className = "chat-project";
      node.dataset.place = project.id;
      if (project.folder) node.classList.add("connect-folder");
      else node.dataset.projectId = project.id;
      const art = document.createElement("span");
      art.className = "folder-art";
      art.innerHTML = glyph();
      const toggle = pressable("chat-project-toggle");
      toggle.setAttribute("aria-expanded", "false");
      const name = wordNode("chat-project-name");
      name.setAttribute("data-tooltip-overflow", "");
      toggle.append(name);
      const start = pressable("chat-project-new");
      // Without a pointer it is always there, below the "+" that adds a project, and no tooltip tells the two apart.
      start.innerHTML = drawn(window.matchMedia?.("(hover: none)")?.matches ? ICONS.newChat : ICONS.plus); // i18n-ignore
      start.title = "New chat";
      const more = pressable("bookmark-menu-button");
      more.innerHTML = MENU_ICON;
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.title = "More";
      node.append(art, toggle, chevron(), start, more);
      rows.set(project.id, node);
    }
    if (project.folder) App.connectFolders?.decorate(node.firstChild, project.folder.device, project.folder.id);
    const name = node.querySelector(".chat-project-name");
    let hint = node.querySelector(".chat-project-hint");
    if (name.textContent !== project.name || (hint?.textContent || "") !== (project.hint || "")) {
      name.textContent = project.name;
      if (project.hint && !hint) name.after(hint = wordNode("chat-project-hint"));
      if (project.hint) hint.textContent = project.hint; else hint?.remove();
      node.querySelector(".chat-project-new").setAttribute("aria-label", App.t("New chat in {name}", { name: calledOf(project) }));
      node.querySelector(".bookmark-menu-button")
        .setAttribute("aria-label", App.t("Project options: {name}", { name: calledOf(project) }));
    }
    return node;
  }
  function dressFolders() {
    for (const { id, folder } of folders.values()) {
      const node = rows.get(id);
      if (node) App.connectFolders.decorate(node.firstChild, folder.device, folder.id);
    }
  }

  function syncToggle(node, { open: isOpenNow, searching }) {
    const toggle = node.querySelector(":scope > .chat-project-toggle");
    if (!toggle) return;
    const expanded = String(Boolean(isOpenNow));
    if (toggle.getAttribute("aria-expanded") !== expanded) toggle.setAttribute("aria-expanded", expanded);
    // While a search shows every project open, a toggle would change nothing.
    if (searching !== toggle.hasAttribute("aria-disabled")) {
      if (searching) toggle.setAttribute("aria-disabled", "true");
      else toggle.removeAttribute("aria-disabled");
    }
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

  // An open project shows its newest chats: a long one would push everything
  // below it out of sight. The open chat is never among the others.
  function shownOf(id, chats) {
    const newest = newestOf();
    if (whole.has(id) || chats.length <= newest + 1) return chats.length;
    return Math.max(newest, chats.findIndex(row => row.classList.contains("is-active")) + 1);
  }
  function sayMore(node, all, name) {
    const words = App.t(all ? "Show less" : "Show more"), said = `${words}: ${name}`;
    const label = node.querySelector("span");
    if (label.textContent !== words) label.textContent = words;
    if (node.getAttribute("aria-label") !== said) node.setAttribute("aria-label", said);
  }
  function moreFor(project, all) {
    let node = mores.get(project.id);
    if (!node) {
      node = pressable("chat-project-empty chat-project-more");
      node.dataset.place = project.id;
      node.append(wordNode("chat-project-more-word"));
      mores.set(project.id, node);
    }
    sayMore(node, all, calledOf(project));
    return node;
  }
  function moreProjects() {
    if (!moreNode) {
      moreNode = pressable("chat-projects-more");
      moreNode.innerHTML = drawn(ICONS.more);
      moreNode.append(wordNode("chat-project-more-word"));
    }
    sayMore(moreNode, wholeList, App.t("Projects"));
    return moreNode;
  }
  function showWhole(id) {
    const hidden = whole.has(id) ? [] : rowsIn(id).filter(row => row.classList.contains("is-folded"));
    glide(rows.get(id), () => { if (!whole.delete(id)) whole.add(id); sync(); });
    hidden[0]?.querySelector("p[role=button]")?.focus({ preventScroll: true });
  }
  function showProjects() {
    const more = !wholeList, before = more ? [...document.querySelectorAll("#bookmarksContainer > .chat-project[hidden]")] : [];
    glide(headingNode, () => { wholeList = more; if (!more) called.clear(); sync(); });
    before.find(node => !node.hidden)?.querySelector(".chat-project-toggle")?.focus({ preventScroll: true });
  }

  // ---- Motion --------------------------------------------------------------

  function quiet() {
    return Boolean(App.motion?.reduced?.()) || !Element.prototype.animate;
  }
  // The rows below a head, `head`, opening or closing (sidebar-glide.js).
  function glide(head, change) {
    if (App.sidebarGlide) App.sidebarGlide.run(change, { head });
    else change();
  }
  function softly(nodes) {
    if (quiet()) return;
    nodes.filter(node => node.isConnected && node.getClientRects().length).slice(0, SOFT_ROWS)
      .forEach(node => App.bookmarkUi?.insertSoftly?.(node));
  }
  // Rows fold to nothing, then `done` takes them out of the list.
  function fold(nodes, done) {
    const shown = nodes.filter(node => node.isConnected && node.getClientRects().length).slice(0, SOFT_ROWS);
    if (quiet() || !shown.length) { done(); return; }
    const animations = shown.map(node => {
      const style = getComputedStyle(node);
      Object.assign(node.style, { overflow: "hidden", minHeight: "0" });
      return node.animate([
        { height: `${node.getBoundingClientRect().height}px`, opacity: 1, paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom, marginBottom: style.marginBottom },
        { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", marginBottom: "0px" },
      ], { duration: App.motion?.ms?.("state") ?? 200, easing: App.motion?.ease?.("out") ?? "ease-out" });
    });
    Promise.all(animations.map(animation => animation.finished.catch(() => {}))).then(() => {
      done();
      shown.forEach(node => ["overflow", "min-height"].forEach(name => node.style.removeProperty(name)));
      animations.forEach(animation => animation.cancel());
    });
  }
  // Safari has no scroll anchoring: a group growing above the visible rows
  // would push them down. Elsewhere the browser keeps them in place itself.
  function keepScroll(change) {
    const scroller = document.querySelector(".sidebar-content");
    if (!scroller || window.CSS?.supports?.("overflow-anchor", "auto")) { change(); return; }
    const top = scroller.getBoundingClientRect().top;
    const anchor = [...document.querySelectorAll("#bookmarksContainer > *")]
      .find(node => node.getClientRects().length && node.getBoundingClientRect().bottom > top);
    const before = anchor?.getBoundingClientRect().top;
    change();
    if (anchor?.isConnected && anchor.getClientRects().length) {
      const delta = anchor.getBoundingClientRect().top - before;
      if (delta) scroller.scrollTop += delta;
    }
  }

  // The chats of a project of either kind, as they stand below it.
  function rowsIn(id) {
    const found = [];
    for (let node = rows.get(id)?.nextElementSibling; node?.matches(".in-project, .chat-project-empty, .is-ghost"); node = node.nextElementSibling) {
      if (node.matches(".bookmark:not(.is-ghost)")) found.push(node);
    }
    return found;
  }
  function chatRows(id) {
    const projectOf = App.chatList.projectLookup();
    return [...document.querySelectorAll("#bookmarksContainer .bookmark")].filter(row => projectOf(row) === id);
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
      const add = () => App.bookmarkUi?.addListRows?.(items);
      // Refresh existing metadata without restarting the opening motion.
      const here = new Set(membersOf(id).map(item => item.id));
      if (quietly || !open.has(id) || items.every(item => here.has(item.id))) add();
      else glide(rows.get(id), () => { add(); sync(); });
    }).catch(error => {
      if (error.stale) return;
      if (gone(error)) { if (quietly) forget(id); else lost(id, error); return; }
      console.warn("Project chats failed:", error);
      if (!quietly) popup("This project’s chats couldn’t be loaded. Try again.");
    }).finally(() => loading.delete(id));
    loading.set(id, request);
    return request;
  }

  // The first page brings the projects; the open ones bring their chats
  // before the list fades in (firebase.js waits on this), so an open project
  // never fills up under the reader's eyes.
  // `kept`: the projects as this browser saw them last, before anybody can ask.
  function adopt(list, { kept = false, placed: chats = null } = {}) {
    projects = clean(list);
    // As this browser kept it: a closed project does not say when it was used.
    if (kept) list?.forEach(project => { if (Number(project?.used)) used.set(project.id, Number(project.used)); });
    replace(chats || {});
    loaded.clear();
    if (kept) return Promise.resolve();
    heard = true;
    App.connectChats?.bring();
    if (placed.size) guide();
    const wanted = ordered().filter(project => !project.draft && open.has(project.id));
    const first = wanted.slice(0, FIRST_PAINT_PROJECTS).map(project => fetchChats(project.id, { quietly: true }));
    wanted.slice(FIRST_PAINT_PROJECTS).forEach(project => fetchChats(project.id, { quietly: true }));
    if (!first.length) return Promise.resolve();
    return Promise.race([
      Promise.allSettled(first),
      new Promise(resolve => window.setTimeout(resolve, FIRST_PAINT_WAIT_MS)),
    ]);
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
    keepScroll(sync);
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
    keepScroll(sync);
    // It may be too old for the list this page has.
    if (projectId && !entry) App.connectChats?.bring();
  }

  function toggle(id) {
    if (!known(id) && !folders.has(id)) return;
    glide(rows.get(id), () => {
      setOpen(id, !open.has(id));
      if (!App.chatList?.setProjectOpen?.(rows.get(id), open.has(id))) sync();
    });
    if (open.has(id) && !folders.has(id)) fetchChats(id);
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
    const apply = (list, place) => keepScroll(() => {
      list.forEach(entry => put(entry, place(entry)));
      sync();
    });
    apply(entries, () => projectId);
    softly(entries.map(entry => document.querySelector(
      `#bookmarksContainer .bookmark:not(.run-entry, .is-folded)[data-id="${cssValue(entry.id)}"]`)).filter(Boolean));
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
    setFolded(false);
    setOpen(project.id, true);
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
    const choices = ordered().filter(project => !project.draft);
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
    const fresh = menuItem(ICONS.add, "New project");
    fresh.addEventListener("click", event => {
      event.stopPropagation();
      nameInMenu();
    });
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

    // "New project" becomes a field in its place: Enter makes the project
    // and moves the chat into it, Escape gives the item back.
    function nameInMenu() {
      const field = document.createElement("div");
      field.className = "bookmark-menu-field";
      field.innerHTML = drawn(ICONS.add);
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = NAME_CHARS;
      input.placeholder = "Project name";
      input.setAttribute("aria-label", "Project name");
      input.setAttribute("enterkeyhint", "done");
      input.autocomplete = "off";
      input.spellcheck = false;
      field.append(input);
      fresh.replaceWith(field);
      place(menu, button);
      input.focus({ preventScroll: true });
      input.addEventListener("keydown", event => {
        if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) { event.stopPropagation(); return; }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!choices.length) { close({ focus: true }); return; }
          field.replaceWith(fresh);
          place(menu, button);
          fresh.focus({ preventScroll: true });
          return;
        }
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        const name = input.value.replace(/\s+/g, " ").trim();
        if (!name) return;
        close({ focus: true });
        const chatRow = row?.isConnected ? row : null;
        chatRow?.classList.add("is-loading");
        create(name).then(project => moveTo(project.id, { keyboard })).catch(createFailed)
          .finally(() => chatRow?.classList.remove("is-loading"));
      });
    }

    place(menu, button);
    if (!choices.length) { nameInMenu(); return; }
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

  // The picker without a chat's menu around it.
  function pickFor(button, ids, { keyboard = false, onMove = null } = {}) {
    if (openMenu?.button === button) { closeMenu(); return; }
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "bookmark-menu";
    menu.setAttribute("role", "menu");
    App.popover?.register(menu, { close: () => closeMenu() });
    App.popover?.opened(menu, { trigger: button });
    App.popover?.menuKeys?.(menu, { close: options => closeMenu(options), opener: button });
    document.body.append(menu);
    button.setAttribute("aria-expanded", "true");
    openMenu = { menu, button, node: button };
    showPicker({ menu, button, ids, keyboard, close: options => closeMenu(options), onMove });
  }

  function showMenu(button, { keyboard = false } = {}) {
    closeMenu();
    const node = button.closest(".chat-project");
    const id = node?.dataset.place;
    const folder = folders.get(id);
    if (!known(id) && !folder) return;
    const menu = document.createElement("div");
    menu.className = "bookmark-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", App.t("Project options: {name}", { name: folder ? calledOf(folder) : nameOf(id) }));
    // What a folder is called and what lies in it is the computer's.
    const entries = [["new", ICONS.newChat, "New chat"], ...(folder ? [["out", ICONS.out, "Hide project"]]
      : [["instructions", App.projectInstructions?.icon, "Instructions"], ["rename", ICONS.rename, "Rename"], ["delete", ICONS.delete, "Delete project"]])];
    if (App.popover?.phone?.()) entries.splice(1, 0, ["create", ICONS.add, "New project"]);
    for (const [action, icon, label] of entries) {
      const item = menuItem(icon, label);
      item.dataset.action = action;
      if (action === "delete") item.classList.add("is-destructive");
      menu.append(item);
    }
    App.popover?.register(menu, { close: () => closeMenu() });
    App.popover?.opened(menu, { trigger: button });
    App.popover?.menuKeys?.(menu, { close: options => closeMenu(options), opener: button });
    document.body.append(menu);
    place(menu, button);
    button.setAttribute("aria-expanded", "true");
    node.classList.add("has-menu");
    openMenu = { menu, button, node };
    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      const fromKeys = keyboard || event.detail === 0;
      closeMenu();
      if (item.dataset.action === "new") newChatIn(id);
      else if (item.dataset.action === "create") startDraft();
      else if (item.dataset.action === "out") takeOut(id, { keyboard: fromKeys });
      else if (item.dataset.action === "instructions") App.projectInstructions?.open(id, { opener: button });
      else if (item.dataset.action === "rename") startRename(id);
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

  // ---- Naming: rename in place, and "+" ------------------------------------------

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
      if (event.key === "Enter" && !(event.isComposing || event.keyCode === 229)) { event.preventDefault(); end(true); }
      else if (event.key === "Escape") { event.preventDefault(); end(false); }
    });
    input.addEventListener("blur", () => end(true));
  }

  function startRename(id) {
    const node = rows.get(id);
    const project = find(id);
    if (!node || !project || node.classList.contains("is-renaming")) return;
    const toggleButton = node.querySelector(".chat-project-toggle");
    const input = nameField(project.name);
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
      rowFor(project);
      syncHero();
      try {
        const data = await call("PATCH", `/projects/${encodeURIComponent(id)}`, { name });
        if (data.project?.name) project.name = data.project.name;
      } catch (error) {
        if (error.stale) return;
        if (lost(id, error)) return;
        project.name = previous;
        popup("This project couldn’t be renamed. Try again.");
      }
      rowFor(project);
      syncHero();
    });
  }

  function startDraft() {
    setFolded(false);
    if (draft) { draft.input.focus({ preventScroll: true }); return; }
    const node = document.createElement("div");
    node.className = "chat-project is-open is-renaming is-draft";
    node.innerHTML = `<span class="folder-art">${glyph()}</span>`;
    const input = nameField("");
    node.append(input);
    draft = { node, input };
    keepScroll(sync);
    softly([node]);
    input.focus({ preventScroll: true });
    onFinish(input, (save, name) => {
      if (!save || !name) {
        draft = null;
        sync();
        heading().querySelector(".chat-projects-add")?.focus({ preventScroll: true });
        return;
      }
      input.disabled = true;
      node.classList.add("is-loading");
      create(name).then(project => {
        draft = null;
        sync();
        rows.get(project.id)?.querySelector(".chat-project-toggle")?.focus({ preventScroll: true });
      }).catch(error => {
        draft = null;
        sync();
        createFailed(error);
      });
    });
  }

  // ---- Deleting, with Undo -----------------------------------------------------------

  function remove(id, { keyboard = false } = {}) {
    const project = find(id);
    if (!project || pendingDeletes.has(id)) return;
    if (armedId === id) disarm();
    const empty = loaded.has(id) && !membersOf(id).length;
    const node = rows.get(id);
    fold([node, empties.get(id)].filter(Boolean), () => {
      const entry = { project, promise: null };
      pendingDeletes.set(id, entry);
      keepScroll(sync);
      softly(chatRows(null).filter(row => membersOf(id).some(meta => meta.id === row.dataset.id)));
      if (!App.undoNotice?.show) { entry.promise = send(id, entry); return; }
      entry.notice = App.undoNotice.show({
        text: empty ? "Project deleted" : "Project deleted. Its chats stay.",
        actionLabel: "Undo",
        duration: UNDO_MS,
        onAction() {
          pendingDeletes.delete(id);
          keepScroll(sync);
          softly([rows.get(id), ...chatRows(id)].filter(Boolean));
          if (keyboard) rows.get(id)?.querySelector(".chat-project-toggle")?.focus({ preventScroll: true });
        },
        onExpire() {
          entry.promise = send(id, entry);
        },
      });
      if (keyboard) entry.notice?.focusAction?.();
    });
  }

  // A folder goes out of the list and nothing else happens to it or its chats.
  function takeOut(id, { keyboard = false } = {}) {
    const project = folders.get(id);
    if (!project) return;
    const change = act => { if (App.sidebarGlide) App.sidebarGlide.run(act, { rows: true }); else act(); };
    change(() => { App.connectFolders.takeOut(id, rowsIn(id)); sync(); });
    const notice = App.undoNotice?.show?.({
      text: App.t("{name} is hidden until a new chat starts there. Its chats stay.", { name: project.name }),
      actionLabel: "Undo",
      duration: UNDO_MS,
      onAction() {
        change(() => { App.connectFolders.bringBack(id); sync(); });
        if (keyboard) rows.get(id)?.querySelector(".chat-project-toggle")?.focus({ preventScroll: true });
      },
    });
    if (keyboard) notice?.focusAction?.();
  }

  async function send(id, entry) {
    const members = membersOf(id);
    // Its chats stay where Undo left them: under their dates.
    const chats = [...placed].filter(([, project]) => project === id);
    members.forEach(meta => { meta.project_id = null; });
    chats.forEach(([chat]) => placed.delete(chat));
    projects = projects.filter(project => project.id !== id);
    pendingDeletes.delete(id);
    open.delete(id);
    saveOpen();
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
    const text = armedId ? nameOf(armedId) : "";
    if (name && name.textContent !== text) name.textContent = text;
  }

  const newestThere = id => membersOf(id).filter(entry => bare(entry.id))
    .sort((one, other) => String(other.timestamp || "").localeCompare(String(one.timestamp || "")))[0]?.id || null;

  function arm(id) {
    if (!known(id)) return;
    armedId = id;
    if (App.temporaryChat?.armed?.()) App.temporaryChat.arm?.(false);
    if (!open.has(id)) {
      setOpen(id, true);
      fetchChats(id);
    }
    document.body.classList.add("project-armed");
    App.connectAccess?.along(newestThere(id));
    syncHero();
    sync();
  }

  function disarm() {
    if (!armedId) return;
    armedId = null;
    document.body.classList.remove("project-armed");
    App.connectAccess?.along(null);
    syncHero();
    sync();
  }

  function newChatIn(id) {
    const folder = folders.get(id);
    if (folder) {
      setOpen(id, true);
      App.connectFolders.start(folder.folder);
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

  // The sidebar's plain "New chat" is a chat in no project.
  document.addEventListener("click", event => {
    if (!quietNewChat && event.target.closest?.("#newRunButton")) disarm();
  }, true);
  // Opening another chat leaves the new one; a temporary chat is in no project.
  window.addEventListener("consensio:run-registry-change", event => {
    if (["visible", "saved-view"].includes(event.detail?.type)) disarm();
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
    const container = document.getElementById("bookmarksContainer");
    if (!container?.contains(event.target)) return;
    const more = event.target.closest(".chat-project-more");
    if (more) { showWhole(more.dataset.place); return; }
    if (event.target.closest(".chat-projects-more")) { showProjects(); return; }
    if (event.target.closest(".chat-projects-add")) { event.stopPropagation(); startDraft(); return; }
    const empty = event.target.closest(".chat-project-empty");
    if (empty) { newChatIn(empty.dataset.projectId); return; }
    const node = event.target.closest(".chat-project");
    if (!node?.dataset.place || node.classList.contains("is-draft") || node.classList.contains("is-renaming")) return;
    if (event.target.closest(".chat-project-new")) { newChatIn(node.dataset.place); return; }
    const options = event.target.closest(".bookmark-menu-button");
    if (options) {
      event.stopPropagation();
      if (openMenu?.button === options) closeMenu();
      else showMenu(options, { keyboard: event.detail === 0 });
      return;
    }
    const toggleButton = node.querySelector(".chat-project-toggle");
    if (toggleButton?.getAttribute("aria-disabled") === "true") return;
    toggle(node.dataset.place);
  });

  // The computers are gone from this browser, and with them what it knew of their folders.
  function forgetFolders() {
    closed.clear();
    for (const id of [...open, ...rows.keys(), ...used.keys()]) if (isFolder(id)) [open, whole, rows, mores, used].forEach(kept => kept.delete(id));
    folders.clear();
    saveOpen();
  }

  function reset() {
    settleDeletes();
    closeMenu();
    setFolded(false);
    wholeList = false;
    called.clear();
    used.clear();
    stands = [];
    projects = [];
    placed = new Map();
    filing.clear();
    heard = false;
    whole.clear();
    mores.clear();
    loaded.clear();
    loading.clear();
    pendingDeletes.clear();
    rows.clear();
    empties.clear();
    draft = null;
    disarm();
    App.projectInstructions?.reset();
  }

  App.chatProjects = Object.freeze({
    syncHeading, collapsed: () => folded, adopt, renew, placedElsewhere, hasChats: id => loaded.has(id), ordered, known, nameOf, isOpen, closeAll, hasInstructions, setInstructions, request: call, lost, rowFor, emptyRowFor, heading, syncToggle, arrange, shown, moreProjects, dressFolders, forgetFolders, usedAt: id => used.get(id) || 0,
    placeOf: placeFor, standsIn, guiding, guide, placed: () => Object.fromEntries(placed), absent, file, join, left, heard: () => heard, shownOf, moreFor, isWhole: id => whole.has(id),
    showPicker, pickFor, closePicker: closeMenu, move, armed: () => armedId, arm, disarm, settle: settleDeletes, reset, icons: ICONS,
  });
})();
