// =====================================================================
// chat-list.js
// App.chatList: the order of the chats in the sidebar. One list for all of
// them, whichever project they stand in and wherever they run: pinned ones
// under "Pinned", the others newest first under quiet date headings: Today,
// Yesterday, Previous 7 days, Previous 30 days, then the month, then the year.
// Which project a chat stands in is said on its own second line
// (chat-about.js). What a project chat gave to others belongs to that project
// and stands on its page (project-page.js), not here: the chat that gave it
// says how it goes. Only a search finds it.
//
// firebase.js and run-view.js add, settle and remove rows wherever a chat
// appears; none of them knows about headings. This module watches the list
// and puts the headings, and the pinned rows, where they belong after every
// change, so a row that arrives any way is grouped the same way. Its own
// writes are already accounted for when the pass ends.
//
// A row keeps the time it had when it joined the list (data-list-time), also
// when its chat is saved with a new one. Only a message moves it: with the
// click that sends it, here or on another device, the chat glides to the top
// of its date, or from an older date to Today. A pinned chat has its place
// from the person. Nothing moves under a pointer and while somebody types.
//
// For an account that has the inbox (inbox.js) what needs the person and what
// runs stand above the list. A search then also finds the settled chats.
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

  let marked = new Set(), pendingMarks = false;
  function draftsChanged() {
    if (pendingMarks) return;
    pendingMarks = true;
    // The field, quote and tray change together before the owner changes.
    queueMicrotask(() => {
      pendingMarks = false;
      const container = window.document?.getElementById("bookmarksContainer");
      if (!container) return;
      const keys = App.composerDrafts?.marked?.() || new Set();
      if (keys.size === marked.size && [...keys].every(key => marked.has(key))) return;
      // Typing must not sort the inbox or trigger its read receipts.
      drawDrafts(container, keys);
    });
  }
  document.addEventListener("input", event => {
    if (event.target.id === "questionInput") draftsChanged();
  }, true);
  window.addEventListener("consensio:attachments-change", draftsChanged);

  function drawDrafts(container, keys, rows) {
    if (!keys.size && !marked.size) return;
    if (App.sidebarDrafts?.draw(container, keys, rows, { isShown, controlOf })) marked = keys;
    else App.later?.load?.("sidebar-drafts", { quiet: true });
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
  // The last key in a field, whichever it was: nothing moves beside someone who
  // types. What the page puts into a field itself (a chat's draft) is no typing.
  const TYPING_MS = 1500;
  // As firebase.js BOOKMARK_MIN_NEW_ROWS: with fewer, the further pages were read already.
  const FEW = 8;
  let typed = 0, retry = 0;
  document.addEventListener("input", event => { if (event.inputType) typed = Date.now(); }, true);
  const typing = () => Date.now() - typed < TYPING_MS;

  // Only display can change which group headings are needed. A swipe
  // updates the row's inline translation every frame.
  const hiddenByStyle = new WeakSet();
  function sync() {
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
    const term = String(document.getElementById("chatSearch")?.value || "").trim().toLowerCase();
    // What a project chat gave to others stands with its entry (connect-tasks.js partOf), as long as that one is here.
    const here = new Set(rows.filter(row => !row.classList.contains("is-undo-pending")).map(row => row.dataset.id));
    const isPart = row => here.has(App.connectTasks?.partOf?.(metas.get(row.dataset.id)));
    for (const row of rows) {
      const time = Number(row.dataset.listTime), sent = sentAt(row);
      if (sent <= time) continue;
      if (isPart(row)) { row.dataset.listTime = String(sent); continue; }
      if (over) { held = true; continue; }
      row.dataset.listTime = String(sent);
      raised.push(row);
      regrouped = true;
    }

    // Whose project a chat stands in: the account's own, else the one of the project chat that works in the same folder.
    const own = App.chatProjects?.ordered?.() || [];
    const known = new Set(own.map(project => project.id));
    const accountProject = row => projectOf(row, metas.get(row.dataset.id), known);
    const projects = new Map(own.map(project => [project.id, project]));
    const members = new Map(own.map(project => [project.id, []])), placeOf = new Map();
    const strays = [];
    for (const row of rows) {
      const id = accountProject(row);
      if (id) { members.get(id).push(row); placeOf.set(row, projects.get(id)); } else strays.push(row);
    }
    const places = App.connectFolders?.places(strays, own.map(project => project.name)) || [];
    for (const place of places) for (const row of place.rows) placeOf.set(row, place);
    for (const { rows: inside, ...project } of App.connectFolders?.projects(places, metas) || []) {
      projects.set(project.id, project);
      members.set(project.id, inside);
    }
    App.chatProjects?.arrange?.([...projects.values()], members);

    const isPinned = row => metas.get(row.dataset.id)?.pinned === true;
    // The chats of a project stand with its one row (project-rows.js). One that somebody pinned keeps its own.
    const folded = new Map([...members].map(([id, inside]) => [id, inside.filter(row => !isPinned(row) && !row.classList.contains("is-undo-pending"))]));
    const inProject = new Set([...folded.values()].flat());
    const still = over || typing();
    const inbox = App.inbox?.on() ? App.inbox.sort(rows, metas, { still, part: isPart, inside: row => inProject.has(row) }) : null;
    const openRow = rows.find(row => row.classList.contains("is-active"));
    const lines = App.projectRows?.place([...projects.values()], { rowsOf: id => folded.get(id), inbox: Boolean(inbox), open: openRow, still }) || [];
    if (inbox?.held || App.projectRows?.held()) {
      held = true;
      if (!over) { clearTimeout(retry); retry = setTimeout(sync, TYPING_MS); }
    }
    if (inbox?.moved.length) regrouped = true;
    waits = held;
    const glide = regrouped ? App.sidebarGlide?.begin({ lifted: [...raised, ...(inbox?.moved || [])] }) : null;
    const byTime = (a, b) => Number(b.dataset.listTime) - Number(a.dataset.listTime);
    // An order made by hand holds until its chat has something new.
    raised.forEach(row => order?.release(row.dataset.id));

    const visible = row => term || !inbox?.snoozed?.(row);
    const shown = (term ? rows : rows.filter(row => !isPart(row) && !inProject.has(row))).filter(visible);
    const inSight = new Set(shown);
    // A task on the page has no row to mark: the entry it stands with is marked in its place.
    const around = openRow && !inSight.has(openRow) && isPart(openRow) ? App.connectTasks?.partOf(metas.get(openRow.dataset.id)) : "";
    // No mark while consens.io answers all of them.
    setClass(container, "is-plain", !rows.some(row => App.connect?.author?.(row.dataset.id)));
    for (const row of rows) {
      const group = inbox?.of(row) || "";
      if ((row.dataset.inbox || "") !== group) { if (group) row.dataset.inbox = group; else delete row.dataset.inbox; }
      // Nothing points at a row under a finger: the check stands there from the start.
      if (group === "you" && window.matchMedia?.("(hover: none)").matches) App.chatSettle?.dress(row); // i18n-ignore
      setClass(row, "in-project", Boolean(accountProject(row)));
      setClass(row, "is-folded", !inSight.has(row));
      setClass(row, "is-around", Boolean(around) && row.dataset.id === around);
      // The kept list is visible before chat-about.js loads; the second line has its room by then (shell.css).
      if (App.chatAbout) App.chatAbout.dress(row, placeOf.get(row) || null, { apart: Boolean(term) });
      else setClass(row, "is-quiet", !placeOf.has(row) && !row.dataset.task);
    }
    App.chatProjects?.told?.();

    const free = shown.filter(row => !inbox?.of(row));
    const pinnedAt = row => toTime(metas.get(row.dataset.id)?.pinned_at) ?? 0;
    const pinned = free.filter(isPinned).sort((a, b) => pinnedAt(b) - pinnedAt(a));
    const dated = free.filter(row => !isPinned(row)).sort(byTime);
    const groupFor = groupsAt(now);
    const dates = [];
    const linesIn = group => (term ? [] : lines.filter(line => line.group === group));
    for (const row of dated) {
      const group = groupFor(Number(row.dataset.listTime)) || TODAY;
      if (dates.at(-1)?.group.key !== group.key) dates.push({ group, rows: [] });
      dates.at(-1).rows.push(row);
    }
    for (const { group, rows } of dates) order?.sort(group.key, rows);
    // Among what somebody has put in an order of their own, a project stands where its time puts it.
    const withLines = new Map(dates.map(({ group, rows }) => [group, [...rows]]));
    for (const { node, time } of linesIn("").sort((a, b) => b.time - a.time)) {
      const group = [...withLines.keys()].find(one => one.key === (groupFor(time) || TODAY).key) || groupFor(time) || TODAY, all = withLines.get(group) || [];
      const next = all.findIndex(row => !App.projectRows.isRow(row) && Number(row.dataset.listTime) < time);
      all.splice(next < 0 ? all.length : next, 0, node);
      withLines.set(group, all);
    }

    const activeProject = openRow ? accountProject(openRow) : null;
    App.projectInstructions?.show(App.chatProjects?.armed?.() || activeProject);

    // The chats on the user's own computers (connect-chats.js) load in pages
    // of their own, and an opened project brings all of its chats
    // (chat-projects.js, data-beyond). One older than what the pages of
    // consens have reached waits, so that "Load more" never puts a newer chat
    // below it.
    // A placeholder that fades out already has the list below it.
    const loading = children.some(node => node.matches(".bookmarks-skeleton:not([aria-hidden])"));
    const onComputer = new Set(rows.filter(row => App.connectChats?.dress(row)));
    const paged = document.getElementById("bookmarksLoadMore")
      ? [...dated, ...inProject].filter(row => !onComputer.has(row) && !row.dataset.beyond).map(row => Number(row.dataset.listTime)) : [];
    // Below the inbox's groups stand only a few chats although three pages were looked through
    // (firebase.js BOOKMARK_EXTRA_PAGES): the button would mostly bring what is settled. What is older
    // has the page All chats. A failed page still offers its retry.
    const few = Boolean(inbox) && !term && !loading && dated.length < FEW;
    const oldest = paged.length && !term && !few ? Math.min(...paged) : -Infinity;
    const isDated = new Set(dated);
    for (const row of rows) {
      if (!onComputer.has(row) && !row.dataset.beyond) continue;
      setHidden(row, !row.dataset.sentAt && ((loading && onComputer.has(row)) || (isDated.has(row) && Number(row.dataset.listTime) < oldest)));
    }
    let planEnd = [];
    if (App.connectChats) {
      planEnd = [few ? null : App.connectChats.moreButton(loading), App.connectChats.awayNote(loading)].filter(Boolean);
      App.connectChats.keep();
    }

    for (const { node, group, time } of lines) setHidden(node, !group && (loading || time < oldest));
    const sections = inbox ? App.inbox.GROUPS.map(group => ({ group, rows: App.projectRows ? App.projectRows.into(inbox.groups.get(group.key), linesIn(group.key), inbox) : inbox.groups.get(group.key) })) : [];
    if (pinned.length) {
      order?.sort("pinned", pinned);
      order?.register("pinned", pinned);
      sections.push({ group: PINNED, rows: pinned });
    }
    for (const { group, rows } of dates) order?.register(group.key, rows);
    for (const [group, rows] of [...withLines].sort(([one], [other]) => one.rank - other.rank)) sections.push({ group, rows });
    if (inbox && term) sections.push({ group: App.inbox.EARLIER, rows: App.inbox.earlierNodes(term) });
    // Loading, an empty search and a load error stay above the list;
    // "Load more" and what a search left out stay below it.
    const headings = new Map();
    const leading = [];
    const trailing = [];
    for (const node of children) {
      if (isRow(node)) continue;
      if (App.projectRows?.isRow(node)) { if (!sections.some(({ rows: all }) => all.includes(node))) node.remove(); continue; }
      if (node.classList.contains("inbox-old")) { if (!sections.at(-1)?.rows.includes(node)) node.remove(); continue; }
      if (node.classList.contains(HEADING)) {
        if (headings.has(node.dataset.group)) node.remove();
        else headings.set(node.dataset.group, node);
      } else if (node.id === "bookmarksLoadMore" || node.id === "bookmarksSearchNote") {
        if (node.id === "bookmarksLoadMore") setHidden(node, few && !node.matches("[data-retry]"));
        trailing.push(node);
      }
      else if (node.id === "planChatsLoadMore" || node.id === "planChatsAway") { if (!planEnd.includes(node)) node.remove(); }
      else leading.push(node);
    }

    const desired = [...leading];
    const draw = ({ group, rows: members }) => {
      const heading = headings.get(group.key) || createHeading(group);
      headings.delete(group.key);
      // Its first node: beside the name may stand a button (chat-settle.js).
      if (heading.firstChild.data !== window.App.t(group.label)) heading.firstChild.data = group.label;
      if (group.key === "you") App.chatSettle?.head(heading, members.filter(node => isRow(node) && isShown(node)));
      // A group whose chats a search or an Undo hides says nothing.
      const hidden = !members.some(node => !node.classList.contains("is-folded") && isShown(node));
      if (heading.hidden !== hidden) heading.hidden = hidden;
      desired.push(heading, ...members);
    };
    sections.forEach(draw);
    desired.push(...trailing, ...planEnd, ...rows.filter(row => !inSight.has(row)));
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
    drawDrafts(container, App.composerDrafts?.marked?.() || new Set(), rows);
    // This pass covered all pending row changes and the headings it just
    // wrote. Focus handlers below can enqueue fresh changes of their own.
    observer?.takeRecords();
    glide?.();
    watchMore();
    if (shifted && active && active !== document.activeElement && active.isConnected && container.contains(active)) {
      active.focus({ preventScroll: true });
    }
  }

  function affectsList({ target, type, attributeName, oldValue, addedNodes, removedNodes }) {
    if (type === "childList" && target.id === "bookmarksContainer") {
      return [...addedNodes, ...removedNodes].some(node => !node.matches?.(".is-ghost"));
    }
    if (type !== "attributes" || target.parentElement?.id !== "bookmarksContainer" || !isRow(target)) return false;
    if (attributeName === "class") {
      // Only a project's chat says something to the page once it is open (its
      // instructions), and a task of a project chat to the row it stands with. Merely selecting another shouldn't sort the whole list during the slide.
      const still = !target.matches(".in-project, .is-folded") && sentAt(target) <= Number(target.dataset.listTime);
      const grouping = classes => (classes || "").split(/\s+/).filter(name =>
        name && !(still && (name === "is-active" || name === "is-loading"))).join(" ");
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
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["class", "style", "hidden", "data-id"] });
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
      if (seen) sync();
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

  // A long press on a chat opens its menu, as its "···" does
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
    const row = event.target.closest?.("#bookmarksContainer .bookmark");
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
    const row = event.target.closest?.("#bookmarksContainer .bookmark[data-id]");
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

  // Arrow keys go through the list.
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const list = document.getElementById("bookmarksContainer");
    if (!step || !list?.contains(event.target)) return;
    const items = [...list.querySelectorAll(".bookmark, .project-row:not([hidden]) > .project-row-open, .inbox-old")]
      .filter(node => !isRow(node) || isReachable(node)).map(node => (isRow(node) ? controlOf(node) : node)).filter(Boolean);
    const at = items.indexOf(event.target);
    const next = at >= 0 && items[at + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
  });

  // The chat above (-1) or below (1) the open one; from the start screen, the first.
  function neighbour(step) {
    const nodes = [...document.querySelectorAll("#bookmarksContainer > .bookmark, #bookmarksContainer > .project-row:not([hidden])")];
    // A folded chat lies at the end of the list: its place is that of the row it stands with.
    const from = nodes.find(node => node.classList.contains("is-active") && !node.classList.contains("is-folded"))
      || nodes.find(node => node.classList.contains("is-around") && !node.classList.contains("is-folded"));
    const rows = nodes.filter(node => node === from || (isRow(node) && isReachable(node)));
    return from ? rows[rows.indexOf(from) + step] || null : (step > 0 && rows[0]) || null;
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

  App.chatList = Object.freeze({ endPress, neighbour, openNeighbour, sync, draftsChanged, groupOf, toTime, projectLookup });
})();
