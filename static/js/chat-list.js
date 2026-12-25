// =====================================================================
// chat-list.js
// App.chatList: the order of the chats in the sidebar. The account's
// projects come first under "Projects" (chat-projects.js). The chats in a
// computer's folder share one heading within their date, where the newest of
// them stands. Pinned
// chats follow under "Pinned"; the others newest first under quiet date
// headings: Today, Yesterday, Previous 7 days, Previous 30 days, then the
// month, then the year.
//
// firebase.js and run-view.js add, settle and remove rows wherever a chat
// appears; none of them knows about headings. This module watches the list
// and puts the headings, and the pinned rows, where they belong after every
// change, so a row that arrives any way is grouped the same way. Its own
// writes are already accounted for when the pass ends.
//
// With the user's own computers connected, what waits for the person stands
// first of all under "Waiting for you", what runs below the projects under
// "Running" (connect-tasks.js), also a chat of a project; a chat glides there
// and back.
//
// A row keeps the time it had when it joined the list (data-list-time): a
// follow-up saves its chat with a new time, and the chat stays where the
// person found it until the list loads again. A run that has no saved chat
// yet is new, so it joins at the top.
//
// On a phone the list also loads its next page as its end comes near, and
// a long press on a row opens the row's menu.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const HEADING = "chat-list-heading";
  const YOU = Object.freeze({ key: "you", label: "Waiting for you", rank: -2 });
  const RUNNING = Object.freeze({ key: "running", label: "Running", rank: -1 });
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

  // Project rows, a project's "New chat" row and the Projects heading come
  // from chat-projects.js, a computer's folders from connect-folders.js; this module only puts them in their place.
  function isProjectNode(node) {
    return node.classList?.contains("chat-project") || node.classList?.contains("chat-project-empty");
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

  // Where each folder stands, by the chat it stands for; `over`: a pointer is
  // on the list, and a folder that would move up waits until it has left.
  let spots = new Map(), over = false, waits = false;
  function place(folders) {
    const stood = spots;
    spots = new Map();
    waits = false;
    for (const folder of folders) {
      const before = over && folder.rows.find(row => row.dataset.id === stood.get(folder.key));
      folder.at = before || folder.rows[0];
      waits ||= folder.at !== folder.rows[0];
      spots.set(folder.key, folder.at.dataset.id);
    }
  }

  function sync() {
    // A closed window (a test's) still delivers its last observations.
    const container = window.document?.getElementById("bookmarksContainer");
    if (!container) return;
    const now = Date.now();
    const metas = new Map((window.bookmarksData || []).map(meta => [meta?.id, meta]));
    // What waits for the person or runs stands above, wherever it belongs: a
    // closed project would hide it. It goes back there afterwards.
    const tasks = App.connectTasks?.connected() ? App.connectTasks : null;
    let regrouped = waits && !over;
    const children = [...container.children];
    const rows = children.filter(isRow);

    // The time a row joined the list, kept on the row.
    let previous = now;
    for (const row of rows) {
      if (!row.dataset.listTime) {
        const meta = metas.get(row.dataset.id);
        const time = meta ? toTime(meta.timestamp) : now;
        row.dataset.listTime = String(time ?? previous);
      }
      previous = Number(row.dataset.listTime) || previous;
    }

    const order = App.sidebarOrder;
    order?.begin();
    const projects = App.chatProjects?.ordered?.() || [];
    order?.sort("projects", projects, project => project.id);
    const known = new Set(projects.map(project => project.id));
    const projectChats = new Map(projects.map(project => [project.id, []]));
    const byTime = (a, b) => Number(b.dataset.listTime) - Number(a.dataset.listTime);
    const free = [];
    for (const row of rows) {
      const place = tasks?.groupOf(row.dataset.id) || "";
      if ((row.dataset.place || "") !== place) {
        regrouped = true;
        // A chat that leaves the tasks is the newest under its date.
        if (row.dataset.place === "running") row.dataset.listTime = String(now);
        if (place) row.dataset.place = place;
        else delete row.dataset.place;
      }
      const project = place ? null : projectOf(row, metas.get(row.dataset.id), known);
      if (project) projectChats.get(project).push(row);
      else free.push(row);
    }

    const pinnedAt = row => toTime(metas.get(row.dataset.id)?.pinned_at) ?? 0;
    // In a project a chat has no place among the pinned, and gets none while it runs.
    const isPinned = row => metas.get(row.dataset.id)?.pinned === true && !(row.dataset.place && projectOf(row, metas.get(row.dataset.id), known));
    const pinned = free.filter(isPinned)
      .sort((a, b) => pinnedAt(b) - pinnedAt(a));
    const loose = free.filter(row => !isPinned(row));
    const dated = loose.filter(row => !row.dataset.place).sort(byTime);
    // A chat that runs, waits for the person or is pinned stands there; it
    // comes back to its folder afterwards.
    const groupFor = groupsAt(now);
    const dates = [];
    for (const row of dated) {
      const group = groupFor(Number(row.dataset.listTime)) || TODAY;
      if (dates.at(-1)?.group.key !== group.key) dates.push({ group, rows: [] });
      dates.at(-1).rows.push(row);
    }
    for (const section of dates) order?.sort(section.group.key, section.rows);
    const folders = App.connectFolders?.group(dates) || [];
    place(folders);
    const inFolder = new Set(folders.flatMap(folder => folder.rows));
    const others = dated.filter(row => !inFolder.has(row));
    const bySince = (a, b) => (tasks.get(b.dataset.id)?.since || 0) - (tasks.get(a.dataset.id)?.since || 0);
    const inLine = row => Number(tasks.get(row.dataset.id)?.state === "queued");
    const running = loose.filter(row => row.dataset.place === "running")
      .sort((a, b) => inLine(a) - inLine(b) || (inLine(a) ? -bySince(a, b) : bySince(a, b)));
    const yours = loose.filter(row => row.dataset.place === "you")
      .sort((a, b) => (tasks.get(b.dataset.id)?.ended || Infinity) - (tasks.get(a.dataset.id)?.ended || Infinity) || 0);

    // While the search field has words every project is open, and a project
    // shows where its name or one of its chats matches (filterBookmarks
    // shows and hides the chats).
    const term = String(document.getElementById("chatSearch")?.value || "").trim().toLowerCase();
    const openRow = rows.find(row => row.classList.contains("is-active"));
    const activeProject = openRow ? projectOf(openRow, metas.get(openRow.dataset.id), known) : null;
    const armed = App.chatProjects?.armed?.() || null;
    App.projectInstructions?.show(armed || activeProject);
    const projectNodes = [];
    const folded = Boolean(!term && App.chatProjects?.collapsed?.());
    const projectBlocks = [];
    for (const project of projects) {
      const chats = projectChats.get(project.id).sort(byTime);
      const scope = "project/" + project.id;
      order?.sort(scope, chats);
      const open = Boolean(term) || App.chatProjects.isOpen(project.id);
      const node = App.chatProjects.rowFor(project);
      const count = term ? chats.length : App.chatProjects.shownOf(project.id, chats);
      chats.forEach((row, index) => {
        setClass(row, "in-project", true);
        setClass(row, "is-folded", folded || !open || index >= count);
        setClass(row, "folder-chat", false);
        setClass(row, "folder-end", false);
        if (App.connectChats?.dress(row)) setHidden(row, false);
        App.connectTasks?.dress(row);
      });
      const more = !folded && open && count < chats.length ? App.chatProjects.moreFor(project.id, chats.length) : null;
      tasks?.hides?.(node, chats);
      setClass(node, "is-open", open);
      setClass(node, "is-current", armed === project.id || (!open && activeProject === project.id));
      const matches = !term || project.name.toLowerCase().includes(term) || chats.some(isShown);
      setHidden(node, folded || !matches);
      App.chatProjects.syncToggle?.(node, { open, searching: Boolean(term) });
      projectNodes.push(node, ...chats, ...(more ? [more] : []));
      projectBlocks.push({ node, ids: [project.id], last: open ? more || chats.at(-1) : null });
      order?.register(scope, chats);
      // An open project without a chat offers one; an Undo still pending
      // counts as a chat, so the row does not flicker for its few seconds.
      if (!folded && open && !term && !chats.length) projectNodes.push(App.chatProjects.emptyRowFor(project));
    }
    order?.blocks("projects", projectBlocks);
    for (const row of free) {
      setClass(row, "folder-chat", inFolder.has(row));
      if (inFolder.has(row)) continue;
      setClass(row, "folder-end", false);
      setClass(row, "in-project", false);
      setClass(row, "is-folded", false);
    }
    const loading = children.some(node => node.classList.contains("bookmarks-skeleton"));
    const blocks = new Map();
    for (const folder of folders) {
      const open = Boolean(term) || App.connectFolders.isOpen(folder.key);
      const count = term ? folder.rows.length : App.connectFolders.shownOf(folder);
      const node = App.connectFolders.rowFor(folder);
      folder.rows.forEach((row, index) => {
        setClass(row, "in-project", true);
        setClass(row, "is-folded", !open || index >= count);
      });
      tasks?.hides?.(node, folder.rows);
      setClass(node, "is-open", open);
      setClass(node, "is-current", !open && folder.rows.includes(openRow));
      setHidden(node, loading || Boolean(term && !folder.name.toLowerCase().includes(term) && !folder.rows.some(isShown)));
      App.chatProjects.syncToggle(node, { open, searching: Boolean(term) });
      const more = open && count < folder.rows.length ? App.connectFolders.moreFor(folder) : null;
      const end = !more && open ? folder.rows.findLast(row => !row.classList.contains("is-folded") && isShown(row)) : null;
      for (const row of folder.rows) setClass(row, "folder-end", row === end);
      setClass(node, "folder-end", !end && !more);
      blocks.set(folder.at, { node, rows: folder.rows, more });
    }

    // The chats on the user's own computers (connect-chats.js) load in
    // pages of their own. One older than what consens has loaded waits, so
    // that "Load more" never puts a newer chat below it.
    let planEnd = [];
    if (App.connectChats) {
      const loaded = document.getElementById("bookmarksLoadMore")
        ? others.filter(row => !App.connectChats.dress(row)).map(row => Number(row.dataset.listTime)) : [];
      const oldest = loaded.length ? Math.min(...loaded) : -Infinity;
      for (const row of free) {
        if (!App.connectChats.dress(row)) continue;
        const pin = metas.get(row.dataset.id)?.pinned === true;
        setHidden(row, !row.dataset.place && (loading || (!term && !pin && !inFolder.has(row) && Number(row.dataset.listTime) < oldest)));
      }
      free.forEach(row => App.connectTasks?.dress(row));
      planEnd = [App.connectChats.moreButton(loading), App.connectChats.awayNote(loading)].filter(Boolean);
      App.connectChats.keep();
    }

    const sections = [];
    if (running.length) sections.push({ group: RUNNING, rows: running });
    if (pinned.length) {
      order?.sort("pinned", pinned);
      order?.register("pinned", pinned);
      sections.push({ group: PINNED, rows: pinned });
    }
    for (const { group, rows } of dates) {
      const units = [], members = [];
      for (const row of rows) {
        const block = blocks.get(row);
        if (block) {
          members.push(block.node, ...block.rows);
          if (block.more) members.push(block.more);
          order?.register(group.key, block.rows);
          units.push({ node: block.node, last: block.more || block.rows.findLast(item => item.classList.contains("folder-end")), ids: block.rows.map(item => item.dataset.id) });
        } else if (!inFolder.has(row)) {
          members.push(row);
          units.push({ node: row, ids: [row.dataset.id] });
        }
      }
      order?.blocks(group.key, units);
      sections.push({ group, rows: members });
    }

    // Loading, an empty search and a load error stay above the list;
    // "Load more" and what a search left out stay below it.
    const headings = new Map();
    const leading = [];
    const trailing = [];
    const staleProjects = [];
    const wantedProjects = new Set(projectNodes);
    for (const { node, more } of blocks.values()) { wantedProjects.add(node); if (more) wantedProjects.add(more); }
    for (const node of children) {
      if (isRow(node)) continue;
      if (isProjectNode(node)) {
        if (!wantedProjects.has(node)) staleProjects.push(node);
        continue;
      }
      if (node.classList.contains(HEADING)) {
        if (headings.has(node.dataset.group)) node.remove();
        else headings.set(node.dataset.group, node);
      } else if (node.id === "bookmarksLoadMore" || node.id === "bookmarksSearchNote") trailing.push(node);
      else if (node.id === "planChatsLoadMore" || node.id === "planChatsAway") { if (!planEnd.includes(node)) node.remove(); }
      else leading.push(node);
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
    // Above the projects: an open one can be longer than the screen.
    if (yours.length) draw({ group: YOU, rows: yours });
    if (projectNodes.length) {
      const heading = App.chatProjects.heading();
      headings.delete("projects");
      App.chatProjects.syncHeading?.(folded, Boolean(term));
      setHidden(heading, !folded && !projectNodes.some(node => node.classList.contains("chat-project") && !node.hidden));
      desired.push(heading, ...projectNodes);
    }
    staleProjects.forEach(node => node.remove());
    sections.forEach(draw);
    desired.push(...trailing, ...planEnd);
    headings.forEach(node => node.remove());

    // Only what is out of place moves. Moving a node takes focus from it,
    // so the focused row (its "…" after Pin) gets it back.
    const active = document.activeElement;
    const glide = regrouped ? glideFrom(container) : null;
    let moved = false;
    desired.forEach((node, index) => {
      const current = container.children[index] || null;
      if (current === node) return;
      container.insertBefore(node, current);
      moved = true;
    });
    // This pass covered all pending row changes and the headings it just
    // wrote. Focus handlers below can enqueue fresh changes of their own.
    observer?.takeRecords();
    if (moved) glide?.();
    watchMore();
    if (moved && active && active !== document.activeElement && active.isConnected && container.contains(active)) {
      active.focus({ preventScroll: true });
    }
  }

  // A chat that changes its group glides to its new place, and the rows it
  // passes make room; what is out of sight simply stands there.
  function glideFrom(container) {
    const box = container.closest(".sidebar-content")?.getBoundingClientRect();
    if (!box?.height || App.motion?.reduced?.() || document.hidden) return null;
    const inSight = rect => rect.height && rect.bottom > box.top && rect.top < box.bottom;
    const before = new Map();
    for (const node of container.children) {
      const rect = node.getBoundingClientRect();
      if (inSight(rect)) before.set(node, rect.top);
      else if (before.size) break;
    }
    return () => {
      const moves = [];
      for (const [node, top] of before) {
        const rect = node.isConnected ? node.getBoundingClientRect() : null;
        const by = rect?.height ? top - rect.top : 0;
        if (Math.abs(by) >= 1) moves.push([node, by]);
      }
      const options = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
      for (const [node, by] of moves) node.animate?.([{ transform: `translateY(${by}px)` }, { transform: "none" }], options);
    };
  }

  let observer = null;
  function watch() {
    const container = document.getElementById("bookmarksContainer");
    if (!container || observer) return;
    // Rows coming and going, and a row hidden or shown (search, Undo); not
    // what happens inside a row (a run's status words, a title settling).
    observer = new MutationObserver(records => {
      if (records.some(record => record.target === container
          || (record.target.parentElement === container && isRow(record.target) && record.type === "attributes"))) sync();
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    container.addEventListener("pointerenter", event => { over = event.pointerType !== "touch"; });
    container.addEventListener("pointerleave", () => { over = false; if (waits) sync(); });
    // The list can already end inside the scrollport while the drawer
    // is offscreen. Opening it need not change the intersection at all.
    const sidebar = container.closest(".sidebar");
    if (sidebar) new MutationObserver(watchMore).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    phone?.addEventListener?.("change", watchMore);
    sync();
  }

  // ---- On a phone: more chats as the list ends, a long press for the menu --
  const phone = window.matchMedia?.("(max-width: 640px)");

  // A failed page waits for a deliberate retry, even after reopening.
  let moreObserver = null;
  let moreButton = null;
  function watchMore() {
    if (typeof IntersectionObserver !== "function" || !window.document) return;
    const button = phone?.matches
      ? document.querySelector(".sidebar.active #bookmarksLoadMore:not([data-retry])") : null;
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
    const swallow = event => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 400);
  }
  document.addEventListener("pointerdown", event => {
    endPress();
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const row = event.target.closest?.("#bookmarksContainer .bookmark, #bookmarksContainer .chat-project");
    if (!row || row.matches(".is-renaming, .is-pending, .is-deleting, .is-draft")) return;
    if (!phone?.matches && !row.matches(".bookmark[data-id]")) return;
    if (event.target.closest(".bookmark-menu-button, input")) return;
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

  const isReachable = row => isShown(row) && !row.classList.contains("is-folded") && !row.matches(".is-deleting");
  const controlOf = row => (row.classList.contains("run-entry") ? row : row.querySelector(":scope > p[role=button]"));

  // Arrow keys go through the list, a project's name included.
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const list = document.getElementById("bookmarksContainer");
    if (!step || !list?.contains(event.target)) return;
    const items = [...list.querySelectorAll(".bookmark, .chat-project:not([hidden]) > .chat-project-toggle")]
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
    if (!document.hidden) sync();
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

  App.chatList = Object.freeze({ endPress, neighbour, openNeighbour, sync, groupOf, toTime, projectLookup });
})();
