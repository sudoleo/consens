// =====================================================================
// chat-list.js
// App.chatList: the order of the chats in the sidebar. The projects come first
// under "Projects", the person's own and the folders on their computers in one
// list, each with its chats (chat-projects.js). Pinned chats follow under
// "Pinned"; the loose ones newest first under quiet date headings: Today,
// Yesterday, Previous 7 days, Previous 30 days, then the month, then the year.
//
// firebase.js and run-view.js add, settle and remove rows wherever a chat
// appears; none of them knows about headings. This module watches the list
// and puts the headings, and the pinned rows, where they belong after every
// change, so a row that arrives any way is grouped the same way. Its own
// writes are already accounted for when the pass ends.
//
// A chat keeps its place while an answer runs, waits for the person or has
// just ended: its row says so (connect-tasks.js dress), and a closed project
// says it for the rows it hides. All of them together stand on the page Tasks.
//
// A row keeps the time it had when it joined the list (data-list-time), also
// when its chat is saved with a new one. Only a message moves it: with the
// click that sends it, here or on another device, the chat glides to the top
// of its project or date, or from an older date to Today. Its project stays
// where it is until the list is next out of sight, and a pinned chat has its
// place from the person. A loose chat that gets a folder glides there once,
// never under a pointer and never while somebody types.
//
// For an account that has the inbox (inbox.js) the list shows only what needs
// the person, what runs and what they read today, above the pinned chats and
// the projects. Every other row stays in the list, out of sight, so that all
// else goes on as it is. A search then shows two groups, the inbox and the
// earlier chats, the settled ones among them.
//
// On a phone the list also loads its next page as its end comes near, and
// a long press on a row opens the row's menu.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const HEADING = "chat-list-heading";
  const PINNED = Object.freeze({ key: "pinned", label: "Pinned", rank: 0 });
  const TODAY = Object.freeze({ key: "today", label: "Today", rank: 1 });
  const YESTERDAY = Object.freeze({ key: "yesterday", label: "Yesterday", rank: 2 });
  const WEEK = Object.freeze({ key: "week", label: "Previous 7 days", rank: 3 });
  const MONTH = Object.freeze({ key: "month", label: "Previous 30 days", rank: 4 });

  // A saved time as the list gets it: an ISO string from the server, a
  // number, a Date, or a Firestore timestamp that came through as its parts.
  function toTime(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "object" && !(value instanceof Date)) {
      const seconds = Number(value.seconds ?? value._seconds);
      return Number.isFinite(seconds) ? seconds * 1000 : null;
    }
    // A number this small is seconds, not milliseconds.
    if (typeof value === "number") return value < 1e11 ? value * 1000 : value;
    const time = new Date(String(value)).getTime();
    return Number.isNaN(time) ? null : time;
  }

  // Calendar days, so a summer-time change never moves a chat a day.
  function dayStart(now, daysBack = 0) {
    const day = new Date(now);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate() - daysBack).getTime();
  }

  // The group of a chat saved at `value`, seen from `now`. Ranks grow with
  // age, so the list's order is the groups' order.
  // Calendar boundaries and localized labels are shared by all rows
  // in one pass. Midnight and a change of time zone start fresh.
  function groupsAt(now) {
    const today = dayStart(now), yesterday = dayStart(now, 1);
    const week = dayStart(now, 7), month = dayStart(now, 30);
    const date = new Date(now);
    const older = new Map();
    return value => {
      const time = toTime(value);
      if (time === null) return null;
      if (time >= today) return TODAY;
      if (time >= yesterday) return YESTERDAY;
      if (time >= week) return WEEK;
      if (time >= month) return MONTH;
      const day = new Date(time);
      const year = day.getFullYear();
      const sameYear = year === date.getFullYear();
      const key = sameYear ? "month-" + day.getMonth() : "year-" + year;
      if (!older.has(key)) older.set(key, sameYear
        ? { key, label: App.format.month(day), rank: 10 + date.getMonth() - day.getMonth() }
        : { key, label: String(year), rank: 100 + date.getFullYear() - year });
      return older.get(key);
    };
  }
  function groupOf(value, now = Date.now()) {
    return groupsAt(now)(value);
  }

  function isRow(node) {
    return node.classList?.contains("bookmark");
  }

  function isShown(row) {
    return row.style.display !== "none" && !row.hidden && !row.classList.contains("is-undo-pending");
  }

  // Project rows, the lines below them and the Projects heading come from
  // chat-projects.js; this module only puts them in their place.
  function isProjectNode(node) {
    return node.matches?.(".chat-project, .chat-project-empty, .chat-projects-more") === true;
  }

  // Writes a class or attribute only where it changes: every write on a row
  // comes back to sync() through the observer.
  function setClass(node, name, on) {
    if (node.classList.contains(name) !== on) node.classList.toggle(name, on);
  }
  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  // The project a row stands in: its saved chat's, else the one its run was
  // started in (run-view.js, data-project-id); an id the account has no
  // project for is no project.
  function projectOf(row, meta, known) {
    const id = meta && meta.project_id !== undefined ? meta.project_id : row.dataset.projectId;
    return id && known.has(id) ? id : null;
  }

  function createHeading(group) {
    const heading = document.createElement("h3");
    heading.className = HEADING;
    heading.dataset.group = group.key;
    heading.textContent = group.label;
    return heading;
  }

  // When the newest message of a row's chat was sent, or 0: by its run here
  // (run-view.js), or by one on another page (connect-tasks.js).
  const sentAt = row => Math.max(Number(row.dataset.sentAt) || 0, App.connectTasks?.sentAt?.(row.dataset.id) || 0);

  // `over`: a pointer is on the list, and what would move waits until it has left.
  let over = false, waits = false;
  // The list was out of sight: the projects may take their new order (chat-projects.js arrange).
  let fresh = true;
  // The last key in a field, whichever it was: nothing moves beside someone who
  // types. What the page puts into a field itself (a chat's draft) is no typing.
  const TYPING_MS = 1500;
  let typed = 0, retry = 0;
  document.addEventListener("input", event => { if (event.inputType) typed = Date.now(); }, true);
  const typing = () => Date.now() - typed < TYPING_MS;

  // Only display can change which group headings are needed. A swipe
  // updates the row's inline translation every frame.
  const hiddenByStyle = new WeakSet();
  // Folding changes visibility within a block. Its members and their order
  // stay put until the next list update, even in the inbox.
  let visibleProjects = new WeakMap();
  function displayProject(block, open) {
    const { node, project, chats, count, away, armed, markedProject, searching } = block;
    chats.forEach((row, index) => setClass(row, "is-folded", away || !open || index >= count));
    App.connectTasks?.hides?.(node, chats);
    setClass(node, "is-open", open);
    setClass(node, "is-current", armed === project.id || (!open && markedProject === project.id));
    App.chatProjects.syncToggle?.(node, { open, searching });
    const all = count === chats.length;
    const more = !away && open && !searching && (!all || App.chatProjects.isWhole(project.id)) ? App.chatProjects.moreFor(project, all) : null;
    block.last = open ? more || chats.findLast(row => !row.classList.contains("is-folded")) : null;
    // A chat awaiting Undo still counts, so the empty prompt never flickers.
    block.extra = !away && open && !searching && !chats.length ? App.chatProjects.emptyRowFor(project) : more;
  }

  function setProjectOpen(node, open) {
    const block = visibleProjects.get(node);
    if (!block || observer?.takeRecords().some(affectsList)) return false;
    const previous = block.extra;
    displayProject(block, open);
    if (previous !== block.extra) {
      previous?.remove();
      if (block.extra) (block.chats.at(-1) || node).after(block.extra);
    }
    observer?.takeRecords();
    return true;
  }

  function sync() {
    visibleProjects = new WeakMap();
    // A closed window (a test's) still delivers its last observations.
    const container = window.document?.getElementById("bookmarksContainer");
    if (!container) return;
    const now = Date.now();
    const metas = new Map((window.bookmarksData || []).map(meta => [meta?.id, meta]));
    let regrouped = waits && !over, held = false;
    waits = false;
    // Not the pictures of chats that just left (sidebar-glide.js).
    const children = [...container.children].filter(node => !node.classList.contains("is-ghost"));
    const rows = children.filter(isRow);

    // The time a row joined the list, kept on the row.
    let previous = now;
    for (const row of rows) {
      if (row.style.display === "none") hiddenByStyle.add(row);
      else hiddenByStyle.delete(row);
      if (!row.dataset.listTime) {
        const meta = metas.get(row.dataset.id), sent = sentAt(row);
        const time = meta ? toTime(meta.timestamp) : sent || now;
        row.dataset.listTime = String(time ?? previous);
      }
      previous = Number(row.dataset.listTime) || previous;
    }

    const order = App.sidebarOrder;
    order?.begin();
    const raised = [];
    for (const row of rows) {
      const time = Number(row.dataset.listTime), sent = sentAt(row);
      if (sent <= time) continue;
      if (over) { held = true; continue; }
      row.dataset.listTime = String(sent);
      raised.push(row);
      regrouped = true;
    }

    // Which folder a loose row works in, as the list shows it. One that has
    // stood without waits for a quiet moment.
    const folderOf = new Map(), moved = [];
    for (const row of rows) {
      const folder = App.connectFolders?.ofRow(row)?.key || "";
      const stood = row.dataset.folder;
      if (stood === "" && folder && (over || typing())) {
        held = true;
        if (!over) { clearTimeout(retry); retry = setTimeout(sync, TYPING_MS); }
        continue;
      }
      if (stood === "" && folder) { moved.push(row); regrouped = true; }
      if (stood !== folder) row.dataset.folder = folder;
      if (folder) folderOf.set(row, folder);
    }
    const own = App.chatProjects?.ordered?.() || [];
    const known = new Set(own.map(project => project.id));
    const isPinned = row => metas.get(row.dataset.id)?.pinned === true;
    // Decide which folders are listed before sorting the inbox. Hiding a
    // folder frees its chats; folding it leaves them in the project.
    const accountProject = row => projectOf(row, metas.get(row.dataset.id), known);
    const listed = App.connectFolders?.projects(rows.filter(row => folderOf.has(row) && !isPinned(row) && !accountProject(row)),
      own.filter(project => !project.draft).map(project => project.name)) || [];
    const inFolder = new Set(listed.flatMap(folder => folder.rows));
    const placeOf = row => accountProject(row) || (inFolder.has(row) ? folderOf.get(row) : null);
    const inbox = App.inbox?.on() ? App.inbox.sort(rows, metas, { still: over || typing(), isPinned, placeOf }) : null;
    if (inbox?.held) {
      held = true;
      if (!over) { clearTimeout(retry); retry = setTimeout(sync, TYPING_MS); }
    }
    if (inbox?.moved.length) { moved.push(...inbox.moved); regrouped = true; }
    const term = String(document.getElementById("chatSearch")?.value || "").trim().toLowerCase();
    // A search of the inbox has no projects: every chat it finds stands by itself.
    const flat = Boolean(inbox && term);
    const glide = regrouped ? App.sidebarGlide?.begin({ lifted: [...raised, ...moved] }) : null;
    const projectChats = new Map(own.map(project => [project.id, []]));
    const byTime = (a, b) => Number(b.dataset.listTime) - Number(a.dataset.listTime);
    const free = [];
    for (const row of rows) {
      if (inbox && !flat && inbox.of(row)) continue;
      const project = flat ? null : accountProject(row);
      if (project) projectChats.get(project).push(row);
      else free.push(row);
      // An order made by hand holds until its chat has something new.
      if (raised.includes(row)) order?.release(row.dataset.id);
    }

    const pinnedAt = row => toTime(metas.get(row.dataset.id)?.pinned_at) ?? 0;
    const pinned = free.filter(row => !flat && isPinned(row))
      .sort((a, b) => pinnedAt(b) - pinnedAt(a));
    const folders = flat ? [] : listed;
    for (const folder of folders) {
      // A question or an unread answer already has its row in For you.
      if (inbox) folder.rows = folder.rows.filter(row => !inbox.of(row));
      projectChats.set(folder.id, folder.rows);
    }
    const loose = flat ? free : free.filter(row => !inFolder.has(row));
    const dated = inbox ? [] : loose.filter(row => !isPinned(row)).sort(byTime);
    const groupFor = groupsAt(now);
    const dates = [];
    for (const row of dated) {
      const group = groupFor(Number(row.dataset.listTime)) || TODAY;
      if (dates.at(-1)?.group.key !== group.key) dates.push({ group, rows: [] });
      dates.at(-1).rows.push(row);
    }
    for (const { group, rows } of dates) order?.sort(group.key, rows);
    waits = held;

    const projects = !flat && App.chatProjects?.arrange?.([...own, ...folders], { chats: projectChats, news: raised.map(placeOf).filter(Boolean), fresh }) || [];
    if (!flat) fresh = false;
    if (!flat) order?.sort("projects", projects, project => project.id);

    // While the search field has words every project is open, and a project
    // shows where its name or one of its chats matches (filterBookmarks
    // shows and hides the chats).
    const openRow = rows.find(row => row.classList.contains("is-active"));
    const activeProject = openRow ? placeOf(openRow) : null;
    const markedProject = openRow && inbox?.of(openRow) ? null : activeProject;
    const armed = App.chatProjects?.armed?.() || App.connectFolders?.current() || null;
    App.projectInstructions?.show(App.chatProjects?.armed?.() || (known.has(activeProject) ? activeProject : null));
    const projectNodes = [];
    const folded = Boolean(!term && App.chatProjects?.collapsed?.());
    const projectBlocks = [];
    // A placeholder that fades out already has the list below it.
    const loading = children.some(node => node.matches(".bookmarks-skeleton:not([aria-hidden])"));
    const inSight = term || flat ? { list: projects, more: false }
      : App.chatProjects?.shown?.(projects, { ids: [armed, activeProject] }) || { list: projects, more: false };
    const sight = new Set(inSight.list);
    const outOfSight = [];
    for (const project of projects) {
      const chats = projectChats.get(project.id).sort(byTime);
      const scope = "project/" + project.id;
      order?.sort(scope, chats);
      const open = Boolean(term) || App.chatProjects.isOpen(project.id);
      const node = App.chatProjects.rowFor(project);
      const count = term ? chats.length : App.chatProjects.shownOf(project.id, chats);
      const away = folded || !sight.has(project);
      const block = { node, ids: [project.id], project, chats, count, away, armed, markedProject, searching: Boolean(term) };
      for (const row of chats) {
        setClass(row, "in-project", true);
        if (project.folder) continue;
        if (App.connectChats?.dress(row)) setHidden(row, false);
        App.connectTasks?.dress(row);
      }
      displayProject(block, open);
      const matches = !term || project.name.toLowerCase().includes(term) || chats.some(isShown);
      if (project.folder) setClass(node, "is-away", chats.every(row => App.connectChats?.isAway(row.dataset.id)));
      setHidden(node, away || !matches);
      projectNodes.push(node, ...chats);
      if (block.extra) projectNodes.push(block.extra);
      if (!away && !term) visibleProjects.set(node, block);
      if (!sight.has(project)) outOfSight.push(...chats);
      else projectBlocks.push(block);
      order?.register(scope, chats);
    }
    if (!flat) order?.blocks("projects", projectBlocks, projects.map(project => project.id));
    if (!folded && inSight.more) {
      const more = App.chatProjects.moreProjects();
      App.connectTasks?.hides?.(more, outOfSight);
      projectNodes.push(more);
    }
    for (const row of loose) {
      setClass(row, "in-project", false);
      setClass(row, "is-folded", Boolean(inbox) && !flat && !isPinned(row));
    }
    if (inbox) {
      for (const row of rows) {
        const group = inbox.of(row);
        if (group && !flat) { setClass(row, "in-project", false); setClass(row, "is-folded", false); }
        App.inbox.dress(row, flat ? "found" : group);
      }
    }

    // The chats on the user's own computers (connect-chats.js) load in
    // pages of their own. One older than what consens has loaded waits, so
    // that "Load more" never puts a newer chat below it.
    let planEnd = [];
    if (App.connectChats && inbox) {
      for (const row of rows) if (App.connectChats.dress(row)) setHidden(row, loading && !row.dataset.sentAt);
      pinned.forEach(row => App.connectTasks?.dress(row));
      for (const folder of folders) folder.rows.forEach(row => App.connectTasks?.dress(row));
      App.connectChats.keep();
    } else if (App.connectChats) {
      const loaded = document.getElementById("bookmarksLoadMore")
        ? dated.filter(row => !App.connectChats.dress(row)).map(row => Number(row.dataset.listTime)) : [];
      const oldest = loaded.length ? Math.min(...loaded) : -Infinity;
      for (const row of free) {
        if (!App.connectChats.dress(row)) continue;
        const pin = metas.get(row.dataset.id)?.pinned === true;
        setHidden(row, !row.dataset.sentAt && (loading || (!term && !pin && !inFolder.has(row) && Number(row.dataset.listTime) < oldest)));
      }
      free.forEach(row => App.connectTasks?.dress(row));
      planEnd = [App.connectChats.moreButton(loading), App.connectChats.awayNote(loading)].filter(Boolean);
      App.connectChats.keep();
    }

    const sections = [];
    if (flat) {
      sections.push({ group: App.inbox.FOUND, rows: rows.filter(row => inbox.of(row)).sort(byTime) },
        { group: App.inbox.EARLIER, rows: [...rows.filter(row => !inbox.of(row)), ...App.inbox.earlierNodes(term)].sort(byTime) });
    } else if (inbox) for (const group of App.inbox.GROUPS) sections.push({ group, rows: inbox.groups.get(group.key) });
    if (pinned.length) {
      order?.sort("pinned", pinned);
      order?.register("pinned", pinned);
      sections.push({ group: PINNED, rows: pinned });
    }
    for (const { group, rows } of dates) {
      order?.register(group.key, rows);
      sections.push({ group, rows });
    }

    // Loading, an empty search and a load error stay above the list;
    // "Load more" and what a search left out stay below it.
    const headings = new Map();
    const leading = [];
    const trailing = [];
    const staleProjects = [];
    const wantedProjects = new Set(projectNodes);
    for (const node of children) {
      if (isRow(node)) continue;
      if (node.classList.contains("inbox-old")) { if (!flat) node.remove(); continue; }
      if (isProjectNode(node)) {
        if (!wantedProjects.has(node) && !node.classList.contains("is-folding")) staleProjects.push(node);
        continue;
      }
      if (node.classList.contains(HEADING)) {
        if (headings.has(node.dataset.group)) node.remove();
        else headings.set(node.dataset.group, node);
      } else if (node.id === "bookmarksLoadMore" || node.id === "bookmarksSearchNote") {
        // The page All chats goes on from here (chats-page.js).
        if (node.id === "bookmarksLoadMore") setHidden(node, Boolean(inbox));
        trailing.push(node);
      }
      else if (node.id === "planChatsLoadMore" || node.id === "planChatsAway") { if (!planEnd.includes(node)) node.remove(); }
      else leading.push(node);
    }

    // Chats of a search before this one that the words no longer fit.
    if (flat) {
      const wanted = new Set(sections.flatMap(section => section.rows));
      children.filter(node => node.classList.contains("inbox-old") && !wanted.has(node)).forEach(node => node.remove());
    }

    const desired = [...leading];
    const draw = ({ group, rows: members }) => {
      const heading = headings.get(group.key) || createHeading(group);
      headings.delete(group.key);
      if (heading.textContent !== window.App.t(group.label)) heading.textContent = group.label;
      // A group whose chats a search or an Undo hides says nothing.
      const hidden = !members.some(node => !node.classList.contains("is-folded") && isShown(node));
      if (heading.hidden !== hidden) heading.hidden = hidden;
      desired.push(heading, ...members);
    };
    if (inbox) sections.forEach(draw);
    if (projectNodes.length) {
      const heading = App.chatProjects.heading();
      headings.delete("projects");
      App.chatProjects.syncHeading?.(folded, Boolean(term));
      setHidden(heading, !folded && !projectNodes.some(node => node.classList.contains("chat-project") && !node.hidden));
      desired.push(heading, ...projectNodes);
    }
    staleProjects.forEach(node => node.remove());
    if (!inbox) sections.forEach(draw);
    desired.push(...trailing, ...planEnd);
    headings.forEach(node => node.remove());

    // Only what is out of place moves. Moving a node takes focus from it,
    // so the focused row (its "…" after Pin) gets it back.
    const active = document.activeElement;
    let shifted = false;
    desired.forEach((node, index) => {
      const current = container.children[index] || null;
      if (current === node) return;
      container.insertBefore(node, current);
      shifted = true;
    });
    // This pass covered all pending row changes and the headings it just
    // wrote. Focus handlers below can enqueue fresh changes of their own.
    observer?.takeRecords();
    glide?.();
    watchMore();
    if (shifted && active && active !== document.activeElement && active.isConnected && container.contains(active)) {
      active.focus({ preventScroll: true });
    }
  }

  // The glide temporarily restores folded rows and auxiliary buttons. Its
  // cleanup can still be queued when a second tap reverses the motion.
  function affectsList({ target, type, attributeName, oldValue, addedNodes, removedNodes }) {
    if (type === "childList" && target.id === "bookmarksContainer") {
      return [...addedNodes, ...removedNodes].some(node => !node.matches?.(".is-ghost, .chat-project-empty"));
    }
    if (type !== "attributes" || target.parentElement?.id !== "bookmarksContainer" || !isRow(target)) return false;
    if (attributeName === "class") {
      // Only a project needs its active chat brought into sight. Merely
      // selecting a loose chat shouldn't sort the whole list during the slide.
      const loose = !target.classList.contains("in-project") && sentAt(target) <= Number(target.dataset.listTime);
      const grouping = classes => (classes || "").split(/\s+/).filter(name =>
        name && name !== "is-folding" && !(loose && (name === "is-active" || name === "is-loading"))).join(" ");
      return grouping(oldValue) !== grouping(target.className);
    }
    return attributeName !== "style" || hiddenByStyle.has(target) !== (target.style.display === "none");
  }

  let observer = null;
  function watch() {
    const container = document.getElementById("bookmarksContainer");
    if (!container || observer) return;
    observer = new MutationObserver(records => {
      if (records.some(affectsList)) sync();
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["class", "style", "hidden"] });
    container.addEventListener("pointerenter", event => { over = event.pointerType !== "touch"; });
    container.addEventListener("pointerleave", () => { over = false; if (waits) sync(); });
    // The list can already end inside the scrollport while the drawer
    // is offscreen. Opening it need not change the intersection at all.
    const sidebar = container.closest(".sidebar");
    const inView = () => sidebar.classList.contains(drawer?.matches ? "active" : "collapsed") === Boolean(drawer?.matches);
    let seen = sidebar && inView();
    if (sidebar) new MutationObserver(() => {
      if (seen !== inView()) seen = !seen;
      else { watchMore(); return; }
      // Before the first frame of a drawer that opens.
      if (seen) { fresh = true; sync(); }
      watchMore();
    }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    phone?.addEventListener?.("change", watchMore);
    sync();
  }

  // ---- On a phone: more chats as the list ends, a long press for the menu --
  const phone = window.matchMedia?.("(max-width: 640px)");
  // Below this width the sidebar is a drawer (shell.css).
  const drawer = window.matchMedia?.("(max-width: 1099px)");

  // A failed page waits for a deliberate retry, even after reopening.
  let moreObserver = null;
  let moreButton = null;
  function watchMore() {
    if (typeof IntersectionObserver !== "function" || !window.document) return;
    const button = phone?.matches
      ? document.querySelector(".sidebar.active #bookmarksLoadMore:not([data-retry], [hidden])") : null;
    if (button === moreButton) return;
    moreObserver?.disconnect();
    moreButton = button;
    if (!button) return;
    moreObserver = new IntersectionObserver(entries => {
      if (button !== moreButton || !button.isConnected || !entries.some(entry => entry.isIntersecting)) return;
      button.click();
    }, { root: button.closest(".sidebar-content"), rootMargin: "0px 0px 240px 0px" });
    moreObserver.observe(button);
  }

  // A long press on a chat or a project opens its menu, as its "···" does
  // (a sheet on a phone), with a light tick. The click the finger leaves
  // when it lifts lands nowhere; the system's own long press (callout,
  // selection) is off on the rows (layout.css, shell.css).
  const PRESS_MS = 450;
  const PRESS_SLOP = 8;
  let press = null;
  function endPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }
  function swallowClick() {
    // Some touch browsers omit the synthetic click. The next tap already
    // belongs to the menu, even if it follows immediately.
    const stop = () => window.removeEventListener("click", swallow, true);
    const swallow = event => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.addEventListener("pointerdown", stop, { capture: true, once: true });
    setTimeout(stop, 400);
  }
  document.addEventListener("pointerdown", event => {
    endPress();
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const row = event.target.closest?.("#bookmarksContainer .bookmark, #bookmarksContainer .chat-project");
    if (!row || row.matches(".is-renaming, .is-pending, .is-deleting, .is-draft")) return;
    if (!phone?.matches && !row.matches(".bookmark[data-id]")) return;
    if (event.target.closest(".bookmark-menu-button, .bookmark-settle-button, input")) return;
    const button = row.querySelector(":scope > .bookmark-menu-button");
    if (!button) return;
    const started = { id: event.pointerId, x: event.clientX, y: event.clientY, fired: false };
    started.timer = setTimeout(() => {
      started.fired = true;
      try { App.haptic?.("light"); } catch (_) { /* the bridge is optional */ }
      // A pointer's click (detail 1): the menu does not move focus into itself.
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    }, PRESS_MS);
    press = started;
  }, true);
  document.addEventListener("pointermove", event => {
    if (!press || event.pointerId !== press.id || press.fired) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_SLOP) endPress();
  }, true);
  ["pointerup", "pointercancel"].forEach(type => document.addEventListener(type, event => {
    if (!press || event.pointerId !== press.id) return;
    if (press.fired && type === "pointerup") swallowClick();
    endPress();
  }, true));
  document.addEventListener("contextmenu", event => {
    const row = event.target.closest?.("#bookmarksContainer .bookmark[data-id], #bookmarksContainer .chat-project");
    if (!row) return;
    if (row.matches(".is-renaming, .is-pending, .is-deleting") || event.target.closest("input")) return;
    const button = row.querySelector(":scope > .bookmark-menu-button");
    if (!button) return;
    event.preventDefault();
    // Touch already opened the menu on the timer. A second click would close it.
    if (press || event.pointerType === "touch" || button.getAttribute("aria-expanded") === "true") return;
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: event.button === 2 ? 1 : 0 }));
  });

  // --- From chat to chat with the keyboard ------------------------------------------

  const isReachable = row => isShown(row) && !row.classList.contains("is-ghost") && !row.classList.contains("is-folded") && !row.matches(".is-deleting");
  const controlOf = row => (row.classList.contains("run-entry") ? row : row.querySelector(":scope > p[role=button]"));

  // Arrow keys go through the list, a project's name included.
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const list = document.getElementById("bookmarksContainer");
    if (!step || !list?.contains(event.target)) return;
    const items = [...list.querySelectorAll(".bookmark, .inbox-old, .chat-project:not([hidden]) > .chat-project-toggle")]
      .filter(node => !isRow(node) || isReachable(node)).map(node => (isRow(node) ? controlOf(node) : node)).filter(Boolean);
    const at = items.indexOf(event.target);
    const next = at >= 0 && items[at + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
  });

  // The chat above (-1) or below (1) the open one; from the start screen, the first.
  function neighbour(step) {
    const rows = [...document.querySelectorAll("#bookmarksContainer .bookmark")]
      .filter(row => isReachable(row) || row.classList.contains("is-active"));
    const at = rows.findIndex(row => row.classList.contains("is-active"));
    return at < 0 ? (step > 0 && rows[0]) || null : rows[at + step] || null;
  }
  function openNeighbour(step) {
    const row = neighbour(step);
    if (!row) return;
    controlOf(row)?.click();
    row.scrollIntoView?.({ block: "nearest" });
  }

  // "Today" turns into "Yesterday" at midnight, also in a window left open.
  function scheduleMidnight() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5).getTime();
    window.setTimeout(() => {
      sync();
      scheduleMidnight();
    }, next - now.getTime());
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) fresh = true;
    sync();
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch, { once: true });
  else watch();
  scheduleMidnight();

  // Snapshot per search or project operation. A run can gain saved
  // metadata in place, so never reuse this across operations.
  function projectLookup(metas = new Map((window.bookmarksData || []).map(meta => [meta?.id, meta]))) {
    const known = new Set((App.chatProjects?.ordered?.() || []).map(project => project.id));
    return row => projectOf(row, metas.get(row.dataset.id), known);
  }

  App.chatList = Object.freeze({ endPress, neighbour, openNeighbour, sync, setProjectOpen, groupOf, toTime, projectLookup });
})();
