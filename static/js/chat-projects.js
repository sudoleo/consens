// =====================================================================
// chat-projects.js
// App.chatProjects: the projects, named groups of chats. Two kinds look and
// behave alike: those the person made (app/services/chat_projects.py) and
// those that a project chat makes of a folder on the user's computers
// (connect-folders.js). They are looked at and begun on pages of their own
// (projects-page.js, all of them; project-page.js, one). The list of chats has
// neither a project nor its chats: the entry Projects above it says when one
// works, needs the person or has something new; one that is pinned has a row of its own there (sidebar-pins.js). This module keeps the projects and does what is done with
// them: begin a chat or a whole project, rename, delete with Undo, move a chat
// in or out. A folder is the computer's: it can only be hidden, and it is
// never filled from here, for a chat that has begun keeps the folder it works
// in.
//
// A project begins with the first message of its first chat. Until that goes
// out it is nowhere but on this page (`unsaved`), so whoever turns back leaves
// nothing behind. A message that waits for the connection keeps it. Its name is the beginning of that message until the chat has
// its title, and the person's as soon as they give it one.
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
//   glance(id)           what a first message there brings along: the project's name and its newest chats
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
//   told({inside})       the rows say how their chats stand: the entry of the sidebar and the pages follow;
//                        inside: the project of the open chat, which has no row of its own, so the project is marked
//   all()                both kinds, {id, name, hint, folder}
//   stateOf(id)          "needs" the person, "works", "waits" while nothing in it does, "done" and not seen yet, or ""
//   standsAt(id)         the same, and "left" where it is over and changes wait for the person's click
//   standing(id)         how one chat stands itself, without what it gave to others
//   nowOf(id, state)     that state as it is true right now: "away" for work on a computer that cannot be reached
//   halted(id)           this project chat has said nothing since one of its tasks was stopped
//   known(id), nameOf(id), heard()   heard: consens has named the projects
//   titled(id, title, source, topic)   a chat was given its title, perhaps before it stands in the list
//   bring(id), hasChats(id), onPage(id)   all chats of the project whose page is open, whether they are here, and
//                        whether that page was the last one open
//   hasInstructions(id), setInstructions(id, on), request(method, path, body),
//   lost(id, error)      for project-instructions.js; lost: the server no
//                        longer has the project, so it goes here too
//   folderGlyph()        the sign of a project without an icon
//   dressFolders()       the folders' own icons came (folder-icons.js)
//   choices()            the projects a chat can move to
//   showPicker({menu, button, row, ids, keyboard, close, onMove})
//                        the chat menu's "Move to project" (firebase.js)
//   pickFor(button, ids, {keyboard, onMove}), closePicker()
//                        the same list in a menu of its own (chat-select.js)
//   move(bookmarkIds, projectId, {keyboard})   one chat or several, in (an id)
//                        or out (null), with Undo
//   armed(), disarm()    the project a new chat starts in
//   startsIn(), toDraft(id)   the project of whose new chat the field is, "" for one that begins, else null; and
//                        the way to the words that wait there
//   fixes()              the next new chat works where its project does
//   startNew(), begin(words)     a new chat that begins a project, and the project its first message begins;
//                        returns its id
//   sketch(id), awaited(list)    what a waiting first message keeps of the project it begins, null for one that
//                        stands; and all that such messages begin now (connect-outbox.js)
//   unsaved(id), made(id)     it is nowhere but here yet; it stands at consens now: resolves with its id, or null
//                        where it cannot or is gone
//   homeOf(chat)         the project to which Back leads from this chat, or ""
//   about(id), chatsOf(id)       one of either kind {id, name, hint, folder}, and its chats, the last used first
//   leadOf(id), canLead(id)      its project chat, the one that hands out tasks (docs/connect.md "Koordinierender
//                        Chat"), or null; the computer on which one could begin, or null
//   mainOf(id)           that one, else the first chat on a computer: what a project opens on a wide screen
//   newChat(id), startLead(id), leads()   a new chat there, one that becomes the project chat with its first
//                        message, and whether the next message is that one
//   rename(id, name), remove(id, {keyboard}), takeOut(id, {keyboard})   the last two with Undo; a folder is only hidden
//   pinned(id), pin(id, on)   whether it stands in the sidebar; a folder does so in this browser alone
//   menus                what a menu of projects is made of (project-menu.js)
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
    remove: FOLDER + "M9.5 13h5",
    check: "M5 12.5l4.5 4.5L19 7.5",
  });
  const drawn = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  function pressable(name) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = name;
    return button;
  }

  let projects = [];               // as the server keeps them: oldest first
  let placed = new Map();          // a computer's chat, by its bare id -> project id
  const filing = new Map();        // the same, for what is on its way to the server
  let heard = false;               // the server has named the projects
  let folders = new Map();         // key -> a folder on a computer, as connect-folders.js names it
  const used = new Map();          // id -> when a project was last used
  const loaded = new Set();        // projects whose chats came since the list loaded
  const loading = new Map();       // id -> promise of its chats
  const pendingDeletes = new Map(); // id -> {project, notice, members}
  const unsaved = new Map();       // id -> promise of its way to the server, null before; a project that begins
  let armedId = null;
  let armedLead = null;            // the same for the one that becomes the project chat
  let armedFolder = null;          // the same for a folder: nothing is said at consens, only its place stands fast
  // Whose new chat has the field, "" for a project that begins: its words are no draft of another one (composer-drafts.js).
  let startsIn = null;
  let following = null;
  const homes = new Map();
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
        instructions: project.instructions === true, ...(project.auto === true ? { auto: true } : {}),
        ...(typeof project.pinned_at === "string" && project.pinned_at ? { pinned_at: project.pinned_at } : {}) }));
  }

  function find(id) {
    return projects.find(project => project.id === id) || null;
  }
  function known(id) {
    return Boolean(id) && Boolean(find(id)) && !pendingDeletes.has(id);
  }
  // A project that begins has no name yet, only the beginning of a message: "New project" until its chat has a title.
  // Without one after a while, or while the message waits for a connection, the words are better than nothing.
  const NAMELESS_MS = 20_000;
  let nameless = 0;
  function calledNow(project) {
    const left = project.auto && !(unsaved.has(project.id) && navigator.onLine === false) ? Date.parse(project.created_at) + NAMELESS_MS - Date.now() : 0;
    if (!(left > 0 && left <= NAMELESS_MS)) return project.name;
    nameless ||= setTimeout(() => { nameless = 0; syncHero(); sync(); }, left + 50);
    return App.t("New project");
  }
  function nameOf(id) {
    const project = find(id);
    return project ? calledNow(project) : "";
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
  // Its first message went out or waits for the connection.
  const started = id => (App.runRegistry?.list?.() || []).some(run => run.config?.projectId === id) || App.connectOutbox?.begins(id) === true;
  function ordered() {
    return projects.filter(project => !pendingDeletes.has(project.id) && (!unsaved.has(project.id) || started(project.id))).reverse();
  }

  // ---- Both kinds, and how they stand --------------------------------------

  function arrange(list, chats) {
    folders = new Map(list.filter(project => project.folder).map(project => [project.id, project]));
    members = chats;
    homes.clear();
    for (const { id, created_at } of list) {
      const newest = (chats.get(id) || []).reduce((time, row) => {
        homes.set(row.dataset.id, id);
        return Math.max(time, Number(row.dataset.listTime) || 0);
      }, 0);
      used.set(id, Math.max(used.get(id) || 0, newest, App.chatList?.toTime?.(created_at) || 0));
    }
  }
  const all = () => [...ordered(), ...folders.values()].map(project => about(project.id)).filter(Boolean);

  const NEEDS = ["asking", "failed"], WAITS = ["queued", "later", "away"];
  // What a computer last said stays when it goes away, and nobody knows what became of its work. What another plan takes
  // over at once (docs/connect.md "Abos von selbst ausgleichen") does not wait.
  function nowOf(id, state) {
    if (!["running", "queued", "later"].includes(state)) return state || "";
    const own = App.connect?.chat?.(id);
    if (own && App.connect.devices().find(device => device.id === own.device)?.online === false) return "away";
    return state === "later" && App.connectTasks?.get?.(id)?.balance === "moves" ? "running" : state;
  }
  const giverOf = id => App.connectTasks?.partOf?.(metaOf(id)) || "";
  // One of its tasks was stopped after its last word: what it said before is no result of theirs, and nothing more comes.
  function halted(id) {
    const meta = metaOf(id), time = entry => App.chatList?.toTime?.(entry.timestamp) || 0;
    return meta?.coordinates === true && (window.bookmarksData || []).some(part => part?.task?.state === "stopped" && giverOf(part.id) === id && time(part) > time(meta));
  }
  // A task that is done is news only as long as others of the same chat are still at work: after that this chat says how
  // it went, unless it was stopped before it could.
  function newsOf(row) {
    const { state } = App.chatAbout?.standing(row) || {};
    if (state !== "done") return nowOf(row.dataset.id, state);
    if (halted(row.dataset.id)) return "";
    const giver = giverOf(row.dataset.id), from = giver && rowOf(giver);
    return !from || halted(giver) || !["", "done"].includes(App.chatAbout.standing(from).state || "") ? state : "";
  }
  // How a chat stands itself, without the tasks it gave to others.
  function standing(id) {
    const row = rowOf(id), own = (row && App.chatAbout?.standing(row)) || { state: "" };
    return "alone" in own ? own.alone || { state: "" } : own;
  }
  function stateOf(id) {
    const rows = members.get(id) || [], news = new Map(rows.map(row => [row.dataset.id, newsOf(row)]));
    // A project chat that has given away tasks is at work until they are over. How the project stands is up to them.
    const open = new Set([...news].filter(([, state]) => state === "running" || WAITS.includes(state)).map(([chat]) => giverOf(chat)));
    // The project is not done with what was done before the rest was stopped.
    const states = [...news].map(([chat, state]) => (state === "running" && open.has(chat)) || (state === "done" && halted(giverOf(chat))) ? "" : state);
    return states.some(state => NEEDS.includes(state)) ? "needs" : states.includes("running") ? "works" : states.some(state => WAITS.includes(state)) ? "waits" : states.includes("done") ? "done" : "";
  }

  // Besides, "left": what came of it waits for the person's click (task-rows.js changes).
  function standsAt(id) {
    const state = stateOf(id);
    return ["", "done"].includes(state) && (members.get(id) || []).some(row => metaOf(row.dataset.id)?.task?.left) ? "left" : state;
  }

  // What matters most of all projects, with the signs a chat's row has.
  const ENTRY = Object.freeze({ needs: "Projects, one needs you", works: "Projects, one is working", done: "Projects, one has something new" });
  function told({ inside = "" } = {}) {
    const entry = document.getElementById("sidebarProjects"), list = all();
    // A pinned one says itself how it stands, so the entry speaks for the others.
    const pins = list.filter(({ id }) => pinnedAt(id)).sort((one, other) => pinnedAt(one.id) - pinnedAt(other.id) || one.id.localeCompare(other.id));
    App.sidebarPins?.render(pins.map(project => ({ ...project, state: standsAt(project.id) })), inside);
    if (entry) {
      const none = !list.length && !offered, states = new Set(list.filter(({ id }) => !pinnedAt(id)).map(({ id }) => stateOf(id)));
      const state = Object.keys(ENTRY).find(one => states.has(one)) || "";
      if (entry.hidden !== none) entry.hidden = none;
      entry.classList.toggle("is-around", Boolean(inside) && !pinnedAt(inside));
      App.sidebarPins?.sign(entry.querySelector(".sidebar-tasks-sign"), state);
      const label = App.t(ENTRY[state] || "Projects");
      if (entry.getAttribute("aria-label") !== label) entry.setAttribute("aria-label", label);
    }
    nameByTitle();
    window.dispatchEvent(new CustomEvent("consensio:projects"));
  }

  // The title its first chat gets names a project that began with a message: the topic in a few words that comes with it
  // (connect/naming.mjs), else the title itself. A chat at consens has given its project the topic by then
  // (bookmarks.py _name_project). A computer's chat is called by its first
  // words until then, and its list does not say which of the two it is. A task is no first chat, however early it ended.
  const naming = new Set();
  // Titles that come while the first answer is still written: its chat stands in the list only once that is over.
  const titles = new Map();
  const AGAIN_MS = 5000, TRIES = 3;
  const tries = new Map();
  function titled(id, title, source = "generated", topic = "") {
    if (!title || !projects.some(project => project.auto)) return;
    titles.set(id, { id, title, title_source: source, topic });
    nameByTitle();
  }
  function firstOf(id) {
    const chats = chatsOf(id);
    if (chats.length) return chats.filter(chat => !chat.task?.by).at(-1);
    return [...titles.values()].find(chat => homeOf(chat.id) === id || placed.get(bare(chat.id)) === id);
  }
  const plain = words => String(words || "").replace(/\s+/g, " ").replace(/…$/, "").trim().toLowerCase();
  function nameByTitle() {
    for (const project of projects) {
      if (!project.auto || unsaved.has(project.id) || naming.has(project.id)) continue;
      const first = firstOf(project.id), title = String(first?.title || "").replace(/\s+/g, " ").trim();
      if (!title || !(bare(first.id) ? !plain(title).startsWith(plain(project.name)) : first.title_source === "generated")) continue;
      naming.add(project.id);
      call("PATCH", `/projects/${encodeURIComponent(project.id)}`, { name: (first.topic || title).slice(0, NAME_CHARS), auto: true }).then(data => {
        const [named] = clean([data.project]), kept = find(project.id);
        if (!named || !kept) return;
        delete kept.auto;
        Object.assign(kept, named);
        sync();
        syncHero();
      }).catch(error => {
        // Asked again on this page as well, or the first words stay until somebody reloads it.
        const count = (tries.get(project.id) || 0) + 1;
        tries.set(project.id, count);
        if (!error?.stale && count < TRIES) setTimeout(() => { naming.delete(project.id); nameByTitle(); }, AGAIN_MS);
      });
    }
  }

  // The project whose page is open: its older chats come as well, though the list shows all chats beside it.
  let paged = null;
  function bring(id) {
    paged = id;
    return known(id) ? fetchChats(id) : Promise.resolve();
  }
  function about(id) {
    const project = folders.get(id) || (known(id) ? find(id) : null);
    return project && { id, name: calledNow(project), hint: project.hint || "", folder: project.folder || null, since: App.chatList?.toTime?.(project.created_at) || 0 };
  }
  // A chat whose first message has just gone out has a row (run-view.js) and no entry yet. It is one of the project
  // all the same, and may be the only one.
  function beginning({ dataset }) {
    const run = dataset.runId && App.runRegistry?.get?.(dataset.runId);
    if (!run) return null;
    const began = new Date(run.startedAt).toISOString();
    return { id: dataset.id, title: run.bookmark?.title || "", query: run.question || "", project_id: run.config?.projectId, timestamp: began, began, begins: run.runId,
      plan: Boolean(run.config?.planDevice), ...(run.config?.coordinates ? { coordinates: true } : {}) };
  }
  function chatsOf(id) {
    const metas = new Map((window.bookmarksData || []).map(item => [item?.id, item]));
    return (members.get(id) || []).map(row => metas.get(row.dataset.id) || beginning(row)).filter(Boolean)
      .sort((one, other) => String(other.timestamp || "").localeCompare(String(one.timestamp || "")));
  }

  // A pin gives a chat its own row in history. It still belongs to the project.
  const homeOf = chat => homes.get(chat) || "";

  const rowOf = id => document.querySelector(`#bookmarksContainer > .bookmark[data-id="${cssValue(id)}"]`);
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
    entry.out = !projectId;
    const chat = bare(entry.id);
    if (!chat) return;
    if (projectId) placed.set(chat, projectId);
    else placed.delete(chat);
  }
  // Chats the project on the page lacks: they stand further down in the lists of the computers.
  function absent() {
    const here = new Set((window.bookmarksData || []).map(item => bare(item?.id)));
    return [...placed].filter(([chat, project]) => paged === project && !here.has(chat)).map(([chat]) => chat);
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
    // One that only begins: a list that comes in between does not know the chat there yet.
    if (unsaved.has(projectId)) {
      const there = Boolean(await made(projectId));
      put(metaOf(id) || entry, there ? projectId : null);
      sync();
      if (!there) return;
    }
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
    App.composerDrafts?.leaveProject?.(id);
    if ([armedId, armedLead, armedFolder].includes(id)) disarm();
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

  const folderGlyph = () => `<svg class="chat-project-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${FOLDER}"/></svg>`;

  const dressFolders = () => App.chatAbout?.dressIcons();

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

  // Its first message can have gone out in another tab.
  function named(list) {
    const there = clean(list);
    for (const { id } of there) unsaved.delete(id);
    return there;
  }
  // The first page brings the projects.
  // `kept`: the projects as this browser saw them last, before anybody can ask.
  function adopt(list, { kept = false, placed: chats = null } = {}) {
    projects = [...named(list), ...projects.filter(project => unsaved.has(project.id))];
    offered = true;
    // As this browser kept it: a project's newest chat may not be in the list yet.
    if (kept) list?.forEach(project => { if (Number(project?.used)) used.set(project.id, Number(project.used)); });
    replace(chats || {});
    loaded.clear();
    if (kept) return Promise.resolve();
    heard = true;
    App.connectChats?.bring();
    if (placed.size) guide();
    if (known(paged) && !unsaved.has(paged)) fetchChats(paged, { quietly: true });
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
    const there = named(list), own = projects.filter(project => unsaved.has(project.id));
    projects = [...there.filter(project => find(project.id) || !pendingDeletes.has(project.id))
      .map(project => { const has = find(project.id) || {}; delete has.auto; delete has.pinned_at; return Object.assign(has, project); }), ...own];
    if (JSON.stringify(projects) === before) return;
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
  // The person writes there with the results of the project before their eyes ("show me"), the model has only the message.
  const GLANCED = 5;
  function glance(id) {
    const project = folders.get(id) || find(id);
    if (!project) return null;
    const chats = chatsOf(id).filter(chat => chat.title).slice(0, GLANCED).map(chat => {
      const own = bare(chat.id), gist = String(App.connectTasks?.gist?.(chat.id) || chat.gist || "").trim();
      return { title: String(chat.title).slice(0, 200), ...(own ? { chat_id: own } : {}), ...(gist ? { gist: gist.slice(0, 300) } : {}) };
    });
    // One that begins with this message is called by its words.
    return chats.length || !project.auto ? { name: project.name.slice(0, 200), chats } : null;
  }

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

  // ---- A project that begins ---------------------------------------------------

  const ID_LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const freshId = () => "p_" + Array.from(window.crypto.getRandomValues(new Uint8Array(12)), byte => ID_LETTERS[byte % ID_LETTERS.length]).join("");
  // The beginning of a message, for the short while until its chat has a title.
  const FIRST_WORDS = 48;
  function firstWords(words) {
    const line = String(words || "").replace(/\s+/g, " ").trim();
    if (line.length <= FIRST_WORDS) return line || App.t("New project");
    const cutAt = line.lastIndexOf(" ", FIRST_WORDS);
    return line.slice(0, cutAt > FIRST_WORDS / 2 ? cutAt : FIRST_WORDS).replace(/[\s,;:.–-]+$/, "") + "…";
  }

  function startNew() {
    disarm("");
    pressNewChat();
    App.connectAccess?.blank?.();
    if (App.temporaryChat?.armed?.()) App.temporaryChat.arm?.(false);
    takeField("");
  }
  // The first message goes out now. Its chat becomes the project chat wherever it can lead there (leadsAt): the folder is
  // the place, not the project, and can have several of them.
  function begin(words) {
    const next = App.connectAccess?.next?.();
    document.body.classList.add("project-armed");
    const project = { id: freshId(), name: firstWords(words), created_at: new Date().toISOString(), instructions: false, auto: true };
    projects.push(project);
    // It holds only what begins in it here: nothing to fetch.
    loaded.add(project.id);
    unsaved.set(project.id, null);
    armedId = project.id;
    if (leadsAt(next)) armedLead = project.id;
    syncHero();
    sync();
    return project.id;
  }
  // Its message did not go out, or was taken back: nothing began.
  function letGo(id) {
    if (unsaved.get(id) !== null || id === armedId || started(id)) return false;
    unsaved.delete(id);
    projects = projects.filter(project => project.id !== id);
    used.delete(id);
    App.composerDrafts?.leaveProject?.(id, "");
    return true;
  }
  function sketch(id) {
    const project = unsaved.has(id) && find(id);
    return project ? { id, name: project.name, created_at: project.created_at } : null;
  }
  // Also what was written before a reload, or in another tab.
  function awaited(list) {
    const come = clean(list).filter(project => !find(project.id));
    for (const project of come) {
      projects.push({ ...project, auto: true });
      loaded.add(project.id);
      unsaved.set(project.id, null);
    }
    const left = [...unsaved.keys()].filter(letGo);
    if (come.length || left.length) sync();
  }
  // Its message goes out in any case: where consens refuses the project, as a chat of its own.
  function made(id) {
    if (!id || !unsaved.has(id)) return Promise.resolve(id && (known(id) || !heard) ? id : null);
    const { name } = find(id);
    const way = unsaved.get(id) || call("POST", "/projects", { id, name, auto: true }).then(() => {
      unsaved.delete(id);
      sync();
      return id;
    }).catch(error => {
      if (!unsaved.has(id)) return known(id) ? id : null;
      unsaved.set(id, null);
      // Without an answer nothing else gets through either, and the message sent again asks for it once more.
      if (error.stale || !error.status) return id;
      console.warn("Project create failed:", error);
      unsaved.delete(id);
      forget(id);
      popup(error.status === 409 && error.detail ? error.detail : "The project couldn’t be created. Your message goes out as a chat of its own.");
      return null;
    });
    unsaved.set(id, way);
    return way;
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

  // Where a chat can move: the person's own projects that consens knows already.
  const choices = () => ordered().filter(project => !unsaved.has(project.id));
  function showPicker({ menu, button, ids, keyboard = false, close, onMove = null }) {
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
    const found = choices();
    if (!found.length) return;
    menu.classList.add("is-project-picker");
    menu.setAttribute("aria-label", "Move to project");
    const list = document.createElement("div");
    list.className = "bookmark-menu-list";
    for (const project of found) {
      const item = menuItem(ICONS.move, project.name, { role: "menuitemradio", checked: project.id === current, content: true });
      item.addEventListener("click", event => {
        event.stopPropagation();
        close({ focus: true });
        if (project.id !== current) moveTo(project.id, { keyboard: keyboard || event.detail === 0 });
      });
      list.append(item);
    }
    const name = document.createElement("p");
    name.className = "bookmark-menu-name";
    name.setAttribute("aria-hidden", "true");
    name.textContent = "Move to project";
    const parts = [name, list];
    // One chat has this in its own menu.
    if (metas.length > 1 && [...places].some(Boolean)) {
      const out = menuItem(ICONS.remove, "Remove from project");
      out.addEventListener("click", event => {
        event.stopPropagation();
        close({ focus: true });
        moveTo(null, { keyboard: keyboard || event.detail === 0 });
      });
      const divider = document.createElement("div");
      divider.className = "bookmark-menu-divider";
      divider.setAttribute("role", "separator");
      parts.push(divider, out);
    }
    menu.replaceChildren(...parts);

    place(menu, button);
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

  document.addEventListener("pointerdown", event => {
    if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) closeMenu();
  }, true);
  window.addEventListener("resize", () => closeMenu(), { passive: true });
  document.addEventListener("scroll", event => {
    if (openMenu && event.target instanceof Element && event.target.contains(openMenu.node)) closeMenu();
  }, { passive: true, capture: true });

  // ---- Naming ----------------------------------------------------------------

  async function rename(id, name) {
    const project = find(id);
    if (!project || !name || name === project.name) return;
    const { name: previous, auto } = project, named = () => { syncHero(); sync(); };
    project.name = name;
    delete project.auto;
    named();
    try {
      await made(id);
      const data = await call("PATCH", `/projects/${encodeURIComponent(id)}`, { name });
      if (data.project?.name) project.name = data.project.name;
    } catch (error) {
      if (error.stale) return;
      if (lost(id, error)) return;
      Object.assign(project, { name: previous, ...(auto ? { auto } : {}) });
      popup("This project couldn’t be renamed. Try again.");
    }
    named();
  }

  // ---- In the sidebar -----------------------------------------------------------

  function pinnedAt(id) {
    return folders.has(id) ? App.connectFolders.pinnedAt?.(id) || 0 : App.chatList?.toTime?.(find(id)?.pinned_at) || 0;
  }
  const pinning = new Set();
  async function pin(id, on) {
    if (Boolean(pinnedAt(id)) === on || !about(id)) return;
    // Below the others, also where a clock goes wrong.
    const at = Math.max(Date.now(), ...all().map(project => pinnedAt(project.id) + 1));
    const show = () => { sync(); if (on) App.sidebarPins?.reveal(id); };
    if (folders.has(id)) {
      App.connectFolders.pin(id, on ? at : 0);
      show();
      return;
    }
    const put = time => { const project = find(id); if (project) { delete project.pinned_at; if (time) project.pinned_at = time; } };
    let there = find(id).pinned_at || "";
    put(on ? new Date(at).toISOString() : "");
    show();
    // One request at a time: the last wish counts, however fast it changes.
    if (pinning.has(id)) return;
    pinning.add(id);
    try {
      await made(id);
      while (find(id) && Boolean(find(id).pinned_at) !== Boolean(there)) {
        const { project } = await call("PATCH", `/projects/${encodeURIComponent(id)}/pin`, { pinned: !there });
        there = project?.pinned_at || "";
        if (Boolean(find(id)?.pinned_at) === Boolean(there)) put(there);
      }
    } catch (error) {
      if (error.stale || lost(id, error)) return;
      put(there);
      popup(there ? "This project couldn’t be unpinned. Try again." : "This project couldn’t be pinned. Try again.");
    } finally {
      pinning.delete(id);
    }
    sync();
  }

  // ---- Deleting, with Undo -----------------------------------------------------------

  function remove(id, { keyboard = false } = {}) {
    const project = find(id);
    if (!project || pendingDeletes.has(id)) return;
    if ([armedId, armedLead, armedFolder].includes(id)) disarm();
    const empty = loaded.has(id) && !membersOf(id).length;
    const entry = { project, promise: null }, there = App.projectPage?.leaves(id);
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
        there?.({ focus: keyboard });
      },
      onExpire() {
        entry.promise = send(id, entry);
      },
    });
    if (keyboard) entry.notice?.focusAction?.();
  }

  // A folder goes out of the projects and nothing else happens to it or its chats.
  function takeOut(id, { keyboard = false } = {}) {
    const project = folders.get(id);
    if (!project) return;
    if ([armedLead, armedFolder].includes(id)) disarm();
    const there = App.projectPage?.leaves(id);
    App.connectFolders.takeOut(id, members.get(id) || []);
    sync();
    const notice = App.undoNotice?.show?.({
      text: App.t("{name} is hidden until a new chat starts there. Its chats stay.", { name: project.name }),
      actionLabel: "Undo",
      duration: UNDO_MS,
      onAction() {
        App.connectFolders.bringBack(id);
        sync();
        there?.({ focus: keyboard });
      },
    });
    if (keyboard) notice?.focusAction?.();
  }

  async function send(id, entry) {
    const members = membersOf(id);
    const chats = [...placed].filter(([, project]) => project === id);
    const begun = unsaved.get(id);
    members.forEach(meta => { meta.project_id = null; });
    chats.forEach(([chat]) => placed.delete(chat));
    projects = projects.filter(project => project.id !== id);
    unsaved.delete(id);
    pendingDeletes.delete(id);
    sync();
    App.connectOutbox?.apart(id);
    try {
      await begun;
      await call("DELETE", `/projects/${encodeURIComponent(id)}`);
      App.composerDrafts?.drop?.(`project:${id}`);
    } catch (error) {
      // One that consens never confirmed is most likely not there either.
      if (error.stale || gone(error) || (begun !== undefined && !error.status)) return;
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
  // It starts as the sidebar's own button does and remembers the project: the chat's first message carries it
  // (agent-chat.js), so the chat is filed there even if this tab closes.

  function syncHero() {
    const name = document.getElementById("heroProjectName");
    const text = about(armedLead || armedId)?.name || "";
    if (name && name.textContent !== text) name.textContent = text;
    // Its mode and its field's words (agent-chat.js).
    App.agentChat?.renderShell?.();
    App.agentChat?.syncComposer?.();
  }

  // ---- The project chat ------------------------------------------------------------
  // It hands the tasks to chats of their own (connect/coordinate.mjs). A chat is it from its first message on, and only
  // where the next one goes to a plan on a computer that knows of it, and there into a folder or to the whole computer.
  // Until then the new chat is an ordinary one of the project.

  const leadOf = id => chatsOf(id).find(entry => entry.coordinates === true) || null;
  // The chat a project is, where its page has no room or no use: the one that hands out its tasks, else the first one on
  // a computer. Programs that do not say yet when a chat began leave the one that rested longest.
  const mainOf = id => leadOf(id) || chatsOf(id).filter(entry => (bare(entry.id) || entry.plan === true) && !entry.task && !App.connect.isTemporary?.(entry.id))
    .sort((one, other) => String(one.began || one.timestamp || "").localeCompare(String(other.began || other.timestamp || "")) || one.id.localeCompare(other.id))[0] || null;
  const deviceOf = id => (App.connect?.devices?.() || []).find(device => device.id === id && device.online && device.coordinates) || null;
  // In a folder, or on the whole computer, where it finds the folder itself (connect/coordinate.mjs leads).
  const leadsAt = next => Boolean(next && next.access !== "own" && (next.id || (next.access === "all" && deviceOf(next.device)?.leadsAnywhere)));
  function canLead(id) {
    const folder = about(id)?.folder || App.connectFolders?.of?.(newestThere(id));
    return folder ? deviceOf(folder.device) : null;
  }
  function leads() {
    // One is enough: beside it a new chat is an ordinary one.
    const next = armedLead && !leadOf(armedLead) && App.connectAccess?.next?.();
    return leadsAt(next) && Boolean(deviceOf(next.device));
  }
  // Nobody asked for it (project-page.js), so no window opens and no setting changes: model and folder hold for this
  // one chat.
  function startLead(id) {
    const device = canLead(id);
    newChatIn(id, { only: true });
    if (!device) return;
    if (!about(id).folder) App.connectFolders?.pick(device.id, { only: true });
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
    const last = newestThere(id);
    if (last) App.connectAccess?.along(last); else App.connectAccess?.blank();
    takeField(id);
    syncHero();
    sync();
  }

  function takeField(id) {
    startsIn = id;
    App.composerDrafts?.follow?.();
  }
  // `next`: whose new chat follows at once, so that no other draft comes into the field between.
  function disarm(next = null) {
    // Also what a folder's page put in without such a mark.
    App.connectAccess?.along(null);
    App.agentChat?.suggest?.(null);
    const left = armedId, none = !armedId && !armedLead && !armedFolder;
    armedId = armedLead = armedFolder = null;
    if (!none) letGo(left);
    takeField(next);
    if (none) return;
    document.body.classList.remove("project-armed");
    syncHero();
    sync();
  }

  function pressNewChat(press = () => document.getElementById("newRunButton")?.click()) {
    quietNewChat = true;
    try { press(); } finally { quietNewChat = false; }
  }
  function newChatIn(id, { only = false } = {}) {
    const folder = folders.get(id);
    disarm(folder || known(id) ? id : null);
    if (folder) {
      pressNewChat(() => App.connectFolders.start(folder.folder, { only }));
      armedFolder = id;
      takeField(id);
      App.connect?.changed?.();
      syncHero();
      sync();
      return;
    }
    if (!known(id)) { takeField(null); return; }
    pressNewChat();
    arm(id);
  }

  // Where the words for its new chat stand: on its page, unless its project chat has the field there.
  const toDraft = (id, options) => (id && (leadOf(id) || App.watch?.projectChat?.(id)) ? newChatIn(id) : App.watch?.openProject?.(id, options));

  // The sidebar's own "New chat" begins in no project.
  document.addEventListener("click", event => {
    if (!quietNewChat && event.target.closest?.("#newRunButton")) disarm();
  }, true);
  // Opening another chat leaves the new one; a temporary chat is in no project.
  window.addEventListener("consensio:run-registry-change", event => {
    if (["visible", "saved-view"].includes(event.detail?.type)) disarm();
    // Its answers show the tasks (order-tasks.js), which must not push them down later.
    const opens = event.detail?.type === "opening" && App.runRegistry.opening();
    // And the finger leads back from it to the page of its project (projects-page.js).
    if (opens && (metaOf(opens)?.coordinates || homeOf(opens))) App.later?.load("tasks", { quiet: true });
  });
  window.addEventListener("consensio:temporary-chat", event => {
    if (event.detail?.armed) disarm();
  });

  // The computers are gone from this browser, and with them what it knew of their folders.
  function forgetFolders() {
    for (const id of used.keys()) if (isFolder(id)) used.delete(id);
    folders.clear();
  }

  function reset() {
    settleDeletes();
    closeMenu();
    paged = null;
    offered = false;
    members = new Map();
    homes.clear();
    used.clear();
    projects = [];
    placed = new Map();
    filing.clear();
    heard = false;
    loaded.clear();
    loading.clear();
    pendingDeletes.clear();
    unsaved.clear();
    naming.clear();
    pinning.clear();
    titles.clear();
    tries.clear();
    clearTimeout(nameless);
    nameless = 0;
    disarm();
    App.projectInstructions?.reset();
  }

  App.chatProjects = Object.freeze({
    adopt, renew, placedElsewhere, hasChats: id => loaded.has(id), onPage: id => id === paged, ordered, all, known, nameOf, titled, stateOf, standsAt, standing, nowOf, halted, bring, hasInstructions, setInstructions, request: call, lost, folderGlyph, arrange, told, dressFolders, forgetFolders, usedAt: id => used.get(id) || 0,
    homeOf, handsOut: id => metaOf(id)?.coordinates === true, placeOf: placeFor, standsIn, glance, guiding, guide, placed: () => Object.fromEntries(placed), absent, file, join, left, heard: () => heard,
    choices, showPicker, pickFor, closePicker: closeMenu, move, armed: () => armedId, startsIn: () => startsIn, toDraft, about, chatsOf, leadOf, mainOf, canLead, newChat: newChatIn, rename, pinned: id => pinnedAt(id) > 0, pin, remove, takeOut,
    menus: { openAt, menuItem, place, close: closeMenu, openAtButton: () => openMenu?.button || null }, startLead, leads, disarm, startNew, begin, made, sketch, awaited, unsaved: id => unsaved.has(id),
    // Where the next new chat works is the project's.
    fixes: () => Boolean(armedId || armedLead || armedFolder), settle: settleDeletes, reset, icons: ICONS,
  });
})();
