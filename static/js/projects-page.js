// The page Projects (/app/projects): a tile for each project of either kind
// (chat-projects.js), above them the way to begin another. A tile says its
// name, how the project stands and up to three of the tasks in it. What needs the person comes
// first, then what is done with its changes still waiting for the person's click, what is at work, what waits, and what was used last. That order of the tiles is the one
// of the moment the page was opened and the computers had answered, so nothing
// changes its place under a finger. Also the way from this page into a project and back as a phone goes
// it, by a tap and by the finger. watch.js puts the pages in the chat's place.
//
// Exports: window.App.projectsPage
//   render()           draws what is known now
//   anew()             it is opened again: a new order, from the top
//   dayOf(time)        Today, Yesterday, the weekday or the date
//   timeOf(time)       the same, but today the hour
//   leadsHome()        the finger leads from the open chat back to its project
//   slide(from, to, swap)   the change between the two pages; swap() makes it. False: it does not move here
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const isOpen = () => node("projectsPage")?.hidden === false;
  const phone = window.matchMedia?.("(max-width: 640px)");
  const WORDS = Object.freeze({ needs: "Needs you", left: "Changes waiting", works: "Working", waits: "Waiting", done: "Done" });
  const RANK = Object.freeze({ needs: 0, left: 1, works: 2, waits: 3 });
  // As in the sidebar (sidebar-pins.js).
  const TICK = '<svg viewBox="0 0 16 16"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';

  const tiles = new Map();         // id -> its <li>
  let order = null;                // ids as they stood when the page was opened
  let settled = false;             // that order holds
  let opened = 0;                  // when
  let last = "";                   // the project the person went into
  let frame = 0;

  const DAY_MS = 24 * 60 * 60 * 1000;
  function dayOf(time) {
    if (!time) return "";
    const from = new Date().setHours(0, 0, 0, 0);
    if (time >= from) return App.t("Today");
    const back = new Date(from - DAY_MS / 2).setHours(0, 0, 0, 0);
    if (time >= back) return App.t("Yesterday");
    const week = new Date(from);
    week.setDate(week.getDate() - 6);
    return time >= week.getTime() ? App.format.weekday(time) : App.format.date(time, { long: true });
  }
  const timeOf = time => (time && time >= new Date().setHours(0, 0, 0, 0) ? App.format.time(time) : dayOf(time));

  // Two of the same name are told apart by where they lie, or since when they are there.
  function items() {
    const list = projects.all().map(project => ({ ...project, state: projects.standsAt(project.id), used: projects.usedAt(project.id) }));
    const groups = new Map();
    for (const one of list) {
      if (one.folder) continue;
      const name = one.name.toLowerCase();
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(one);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const dates = group.map(one => App.format.date(one.since)), counts = new Map();
      for (const date of dates) counts.set(date, (counts.get(date) || 0) + 1);
      group.forEach((one, i) => {
        if (!one.hint && one.since) one.hint = App.t("Since {date}", { date: counts.get(dates[i]) > 1 ? App.format.dateTime(one.since) : dates[i] });
      });
    }
    return list;
  }
  const inTurn = (one, other) => (RANK[one.state] ?? 4) - (RANK[other.state] ?? 4) || other.used - one.used;

  function options(id) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "project-options" });
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18.5" cy="12" r="1.5"/></svg>';
    button.addEventListener("click", event => {
      event.stopPropagation();
      App.projectMenu.open(button, id, { overview: true, keyboard: event.detail === 0, title: titleOf(tiles.get(id)) });
    });
    return button;
  }
  function make(id) {
    const item = document.createElement("li"), tile = Object.assign(document.createElement("button"), { type: "button", className: "project-tile" });
    const [head, name, hint, tasks, sign] = ["project-tile-head", "project-tile-name", "project-tile-hint", "project-tile-tasks", "project-tile-sign"].map(className => span(className));
    // The person's own words, and the app's in the page's language already.
    for (const part of [head, tasks]) part.dataset.i18nSkip = "";
    name.translate = hint.translate = false;
    name.dataset.tooltipOverflow = "";
    sign.setAttribute("aria-hidden", "true");
    tasks.id = `projectTile-${id}`;
    tile.setAttribute("aria-describedby", tasks.id);
    head.append(name, hint);
    tile.append(head, tasks, sign);
    tile.addEventListener("click", event => {
      last = id;
      App.watch.openProject(id, { focus: event.detail === 0 });
    });
    item.append(tile, options(id));
    tiles.set(id, item);
    return item;
  }
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }
  const titleOf = item => item.querySelector(".project-tile-name");

  // ---- What is in a project ------------------------------------------------------
  const MOST = 3, LINE = Object.freeze({ needs: 0, left: 1, works: 2, waits: 3, done: 4, rest: 5 });
  const IS = Object.freeze({ asking: "needs", failed: "needs", running: "works", queued: "waits", later: "waits", away: "waits", done: "done" });
  // They stand still: the one sign that turns is the project's.
  const MARKS = Object.freeze({
    needs: "<i></i>", left: "<i></i>",
    works: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.6" opacity=".32"/><path d="M6 1.4a4.6 4.6 0 0 1 4.6 4.6"/></svg>',
    waits: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="2.1"/></svg>',
    done: '<svg viewBox="0 0 12 12"><path d="M2.4 6.4l2.4 2.4 4.9-5.3"/></svg>',
    rest: '<svg viewBox="0 0 12 12"><path d="M4 6h4"/></svg>',
  });
  const time = value => App.chatList?.toTime(value) || 0;

  // {lines: [{title, is}], more: how many others, null where nobody knows, only: the chat that is all there is}
  function inside(project) {
    const chats = projects.chatsOf(project.id).filter(chat => !App.connect?.isTemporary?.(chat.id)), lead = chats.find(chat => chat.coordinates === true);
    const all = chats.map(chat => {
      const own = projects.standing(chat.id), task = App.connectTasks?.get(chat.id), saved = chat.task?.state || "";
      // Reading a result ends its news, and the task's own entry still says how it ended.
      const state = projects.nowOf(chat.id, task?.state || own.state || (["running", "queued", "later"].includes(saved) ? saved : ""));
      const is = App.taskRows.left(chat.id) && !["needs", "works", "waits"].includes(IS[state]) ? "left" : IS[state] || (saved === "done" ? "done" : "rest");
      return { chat, is, title: chat.title || chat.query || "", asks: task?.asks || "", since: task?.since || own.since || 0,
        // While it works its chat is used again and again, and the lines must not change places for that.
        at: is === "works" ? task?.since || time(chat.began) : time(chat.timestamp) };
    });
    // The project chat is the project itself, and a task only where it is the one that needs somebody.
    const lines = all.filter(({ chat, is }) => chat !== lead || is === "needs").sort((one, other) => LINE[one.is] - LINE[other.is] || other.at - one.at);
    const only = all.length === 1 || !lines.length ? all.find(({ chat }) => chat === lead) || all[0] || null : null;
    return only || !all.length ? { lines: [], more: 0, only, here: all.length } : { lines: lines.slice(0, MOST), more: lines.length <= MOST ? 0 : knowsAll(project, chats, lead) ? lines.length - MOST : null, only: null, here: all.length };
  }
  // A list ends somewhere, and older chats of the project may stand below that.
  function knowsAll({ id, folder, since }, chats, lead) {
    const began = folder ? time(lead?.began) : since || 0, own = chats.map(chat => App.connect?.chat?.(chat.id)).filter(Boolean);
    if (!folder) {
      if (!projects.heard()) return false;
      if (!projects.hasChats(id) && App.bookmarkUi?.reaches?.() > began) return false;
      const here = new Set(own.map(({ chat }) => chat));
      if (Object.entries(projects.placed()).some(([chat, place]) => place === id && !here.has(chat))) return false;
    }
    return [...new Set([folder?.device, ...own.map(({ device }) => device)])].every(device => !device || App.connectChats?.reaches(device) <= began);
  }
  // Nothing was given away: the line says how the project itself stands.
  let minute = 0;
  function alone({ state, used }, only) {
    if (state === "needs") return only?.asks || App.t(WORDS.needs);
    if (state === "works" && only?.since) {
      minute ||= setTimeout(() => { minute = 0; schedule(); }, 60_000);
      return App.t("Working for {time}", { time: App.format.duration(Date.now() - only.since, { minutes: true }) });
    }
    if (state === "done") return (only && (App.connectTasks?.gist(only.chat.id) || projects.standing(only.chat.id).gist)) || App.t(WORDS.done);
    if (state) return App.t(WORDS[state]);
    const day = dayOf(used);
    return !day ? "" : day === App.t("Today") ? App.t("Last used today") : day === App.t("Yesterday") ? App.t("Last used yesterday") : App.t("Last used on {day}", { day });
  }
  const span = (className, words = "") => Object.assign(document.createElement("span"), { className, textContent: words });
  function line({ title, is }) {
    const at = span("project-tile-line"), mark = span("project-tile-mark"), name = span("project-tile-task", title);
    at.dataset.is = is;
    mark.innerHTML = MARKS[is];
    mark.setAttribute("aria-hidden", "true");
    name.translate = false;
    at.append(mark, name, span("visually-hidden", `${is === "rest" ? "" : `, ${App.t(WORDS[is])}`}. `));
    return at;
  }
  // How many lines a project gets whose chats the computers are about to name: consens says at once how many there are.
  let waits = 0;
  function awaited(id, here) {
    const left = SETTLES_MS - (Date.now() - opened), count = left > 0 ? Object.values(projects.placed()).filter(place => place === id).length : 0;
    if (count <= here) return 0;
    waits ||= setTimeout(() => { waits = 0; schedule(); }, left + 50);
    return Math.max(1, Math.min(count - 1, MOST + 1));
  }
  function fill(at, project) {
    const { lines, more, only, here } = inside(project), room = awaited(project.id, here), words = lines.length || (room && !project.state) ? "" : alone(project, only);
    const tall = Math.max(Number(at.style.getPropertyValue("--lines")) || 1, room, lines.length + (more === 0 ? 0 : 1));
    // What stands below a tile keeps its place while somebody looks: the tile grows if it must, and never shrinks.
    if (at.style.getPropertyValue("--lines") !== String(tall)) at.style.setProperty("--lines", tall);
    const drawn = JSON.stringify([words, more, lines.map(({ title, is }) => [title, is])]);
    if (at.dataset.drawn === drawn) return;
    at.dataset.drawn = drawn;
    at.replaceChildren(...lines.map(line), ...(words ? [span("project-tile-word", words)] : []),
      ...(more === 0 ? [] : [span("project-tile-more", more ? App.t("+ {count} more", { count: App.format.number(more) }) : App.t("+ more"))]));
  }

  // Right after a start the computers have not said yet how their projects stand: the order is open for this long, or
  // until a hand is on the page.
  const SETTLES_MS = 4000;
  const ready = () => !App.connect || (!["idle", "loading"].includes(App.connect.status()) && App.connectTasks?.heard?.() !== false);
  function label(at, words) {
    if (at.getAttribute("aria-label") !== words) at.setAttribute("aria-label", words);
  }
  function dress(item, project) {
    const { name, hint, state } = project, [tile, more] = [item.firstChild, item.querySelector(".project-tile-hint")], [, tasks, sign] = tile.children;
    const full = [name, hint].filter(Boolean).join(" · ");
    label(item.lastElementChild, App.t("Project options: {name}", { name: full }));
    const waits = projects.chatsOf(project.id).filter(chat => App.taskRows.left(chat.id)).sort((one, other) => time(other.timestamp) - time(one.timestamp))[0];
    item._changes = App.taskRows.changes(item._changes, waits?.id, waits?.title || waits?.query, Boolean(waits));
    if (item._changes && item._changes.parentNode !== item) tile.after(item._changes);
    item.classList.toggle("has-changes", Boolean(waits));
    label(tile, state ? `${full}, ${App.t(WORDS[state])}` : full);
    say(titleOf(item), name);
    say(more, hint || "");
    if (more.hidden !== !hint) more.hidden = !hint;
    fill(tasks, project);
    if (item.dataset.state === state) return;
    item.dataset.state = state;
    sign.classList.toggle("spinner", state === "works");
    sign.innerHTML = state === "done" ? TICK : "";
  }

  function render(unseen = false) {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!isOpen() && unseen !== true) return;
    const list = items(), here = new Map(list.map(item => [item.id, item]));
    const known = order && settled ? order.filter(id => here.has(id)) : [];
    if (isOpen()) {
      opened ||= Date.now();
      settled ||= ready() || Date.now() - opened > SETTLES_MS;
    }
    const placed = new Set(known);
    order = [...known, ...list.filter(item => !placed.has(item.id)).sort(inTurn).map(item => item.id)];
    const body = node("projectsPageBody");
    for (const [id, item] of tiles) if (!here.has(id)) { item.remove(); tiles.delete(id); }
    order.forEach((id, index) => {
      const item = tiles.get(id) || make(id);
      dress(item, here.get(id));
      if (body.children[index] !== item) body.insertBefore(item, body.children[index] || null);
    });
    node("projectsPageEmpty")?.toggleAttribute("hidden", Boolean(order.length) || !projects.heard());
  }
  function schedule() {
    if (!frame && isOpen()) frame = requestAnimationFrame(() => render());
  }

  // ---- One page further, and back ------------------------------------------------
  // On a phone the project comes in from the right over all projects, and goes out there again. Its field belongs to it.

  // How far the page below stays behind, and how much of it is left in sight.
  const BEHIND = .28, DIM = .45;
  const page = () => node("projectPage");
  const field = () => document.querySelector(".input-section");
  // {aside, parts, arrived}: the page that is only painted, and what moves.
  let moving = null;

  // `share`: 0 while the project stands there, 1 once it is gone. From a chat it comes over that one instead.
  function shift(share) {
    if (moving.home) return [[page(), { translate: `${(share - 1) * moving.width}px 0` }]];
    const width = moving.width, over = { translate: `${share * width}px 0` };
    return [[page(), over], [field(), over], [node("projectsPage"), { translate: `${(share - 1) * BEHIND * width}px 0`, opacity: DIM + (1 - DIM) * share }]].filter(([part]) => part);
  }
  function begin(aside, at, width = document.documentElement.clientWidth, home = "") {
    end();
    aside.classList.add("is-aside");
    aside.style.setProperty("--aside-top", `${-at}px`);
    page().classList.add(home ? "is-coming" : "is-over");
    document.body.classList.add("is-paging");
    moving = { aside, width, home, parts: [], arrived: false };
  }
  function run(from, to, timing, then) {
    const mine = moving, start = shift(from), stop = shift(to);
    mine.parts = start.map(([part, frames], index) => part.animate([frames, stop[index][1]], { ...timing, fill: "both" }));
    mine.parts[0].finished.then(() => { if (moving === mine) then(); }, () => {});
  }
  function end() {
    if (!moving) return;
    const { parts, aside } = moving;
    parts.forEach(part => part.cancel());
    for (const [part] of shift(0)) { part.style.translate = ""; part.style.opacity = ""; }
    moving = null;
    aside.classList.remove("is-aside");
    aside.style.removeProperty("--aside-top");
    page().classList.remove("is-over", "is-coming");
    document.body.classList.remove("is-paging");
    App.projectPage?.gone();
  }

  function slide(from, to, swap) {
    // The finger brought it there.
    if (moving?.arrived && to.id === "projectsPage") { swap(); end(); return true; }
    end();
    if (!phone?.matches || App.motion?.reduced?.() || !from.animate) return false;
    const back = to.id === "projectsPage";
    begin(from, window.scrollY || 0);
    swap();
    const mine = moving, share = back ? 0 : 1;
    const go = () => { if (moving === mine) run(share, 1 - share, { duration: App.motion.ms("page"), easing: App.motion.ease("slide") }, end); };
    // Held until the new page is painted, as in Settings (settings-phone.js slide): else half the way is gone in the first picture.
    if (document.hidden) go();
    else {
      for (const [part, styles] of shift(share)) Object.assign(part.style, styles);
      requestAnimationFrame(() => requestAnimationFrame(go));
    }
    return true;
  }

  // The finger takes the project along to the right, as it opens the list of chats on every other page (app-init.js).
  const SLOP = 10, EDGE = 24;
  let drag = null;
  // The project of the chat on the screen, or "".
  const homeNow = () => (document.body.classList.contains("is-watch-view") ? "" : projects.homeOf(App.connectTasks.front()));
  // The header and the swipe must lead to the same page. While opening a
  // different chat the registry can still name the one being left.
  const back = node("chatProjectBack");
  // {home, all}. The project chat is the project where it opens in place of the page: from there the way leads to `all`.
  const destination = () => {
    if (App.runRegistry?.opening?.() || document.body.matches(".is-hero, .temporary-chat, .is-watch-view")) return null;
    const front = App.connectTasks.front(), home = homeNow();
    if (home) return { home, all: App.watch.projectChat?.(home) === front };
    // Its first message is on its way, and the computer has not given the chat an id yet.
    const { projectId = "", planDevice } = (!front && App.runRegistry?.visible?.()?.config) || {};
    return projectId && projects.about(projectId) ? { home: projectId, all: Boolean(App.watch.roomBeside?.() && planDevice && !App.watch.projectChat(projectId)) } : null;
  };
  if (back) {
    const label = back.querySelector("span");
    const sync = () => {
      const to = destination();
      if (to) {
        const words = App.t(to.all ? "Projects" : "Back to project"), name = App.t(to.all ? "Back to projects" : "Back to project");
        if (label.textContent !== words) label.textContent = words;
        if (back.getAttribute("aria-label") !== name) { back.setAttribute("aria-label", name); back.title = name; }
      }
      if (back.hidden === Boolean(to)) back.hidden = !to;
    };
    back.addEventListener("click", () => {
      const to = destination();
      if (to?.all) App.watch.openProjects({ anew: false });
      else if (to) App.watch.openProject(to.home, { restore: true });
    });
    window.addEventListener("consensio:projects", sync);
    window.addEventListener("consensio:view-changed", sync);
    window.matchMedia?.("(min-width: 1200px)").addEventListener?.("change", sync);
    window.addEventListener("consensio:run-registry-change", event => {
      if (["created", "visible", "visible-cleared", "opening", "opening-failed", "saved-view", "conversation-selected", "cleared"].includes(event.detail?.type)) sync();
    });
    sync();
  }
  function takes(event) {
    if (event.pointerType !== "touch" || !phone?.matches || moving || !page()?.animate || (page().hidden && !homeNow())) return "";
    if (document.querySelector("dialog[open], .sidebar.active") || App.popover?.anyOpen?.()) return "";
    const { target } = event;
    if (!(target instanceof Element) || !target.closest(".project-page, .input-section, body") || target.closest("[data-popover], .bookmark-menu")) return "";
    if (event.clientX <= EDGE) return "edge";
    if (target.closest("input, textarea, select, [contenteditable='true'], pre, table, [data-own-swipe]")) return "";
    return document.getSelection?.()?.isCollapsed === false ? "" : "page";
  }
  function follow() {
    if (!drag?.moving) return;
    drag.frame = 0;
    for (const [part, styles] of shift(drag.share)) Object.assign(part.style, styles);
  }
  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return;
    if (drag?.moving) end();
    drag = null;
    const from = takes(event);
    if (from) drag = { home: page().hidden ? homeNow() : "", id: event.pointerId, x: event.clientX, y: event.clientY, from, share: 0, frame: 0, pace: App.motion.finger() };
  }, true);
  document.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    const across = event.clientX - drag.x, down = Math.abs(event.clientY - drag.y);
    drag.pace.add(event.clientX, event.timeStamp);
    if (!drag.moving) {
      if (Math.abs(across) < SLOP && down < SLOP) return;
      if (across < SLOP || down > across) { drag = null; return; }
      if (drag.from === "page" && (across < 2 * SLOP || across < 2 * down)) return;
      drag.moving = true;
      drag.start = across;
      drag.width = document.documentElement.clientWidth;
      if (App.motion?.reduced?.()) return;
      if (drag.home) {
        if (App.projectPage.behind(drag.home)) begin(page(), App.watch.stoodAt("project", drag.home), drag.width, drag.home);
      } else {
        render(true);
        begin(node("projectsPage"), App.watch.stoodAt("projects"), drag.width);
      }
    }
    drag.share = Math.max(0, Math.min(1, (across - drag.start) / drag.width));
    if (moving) drag.frame ||= requestAnimationFrame(follow);
  }, { capture: true, passive: true });
  function release(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const { moving: moved, home, share, pace, frame: next } = drag;
    drag = null;
    cancelAnimationFrame(next);
    if (!moved) return;
    const stop = click => { click.preventDefault(); click.stopPropagation(); };
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, true), 80);
    const lifted = event.type === "pointerup", speed = lifted ? pace.speed(event.timeStamp) : 0;
    const goes = lifted && (speed > .5 ? share > .05 : speed > -.5 && share > 1 / 3);
    const leave = home ? () => { App.watch.openProject(home, { restore: true }).then(end); } : () => { if (moving) moving.arrived = true; App.watch.openProjects({ anew: false }); };
    if (!moving) { if (goes) leave(); return; }
    const width = moving.width, way = goes ? 1 - share : share;
    if (way * width < 1) { if (goes) leave(); else end(); return; }
    run(share, goes ? 1 : 0, App.motion.carry(way * width, width, goes ? speed : -speed, "page"), goes ? leave : end);
  }
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);

  App.projectsPage = Object.freeze({ render: () => render(), dayOf, timeOf, slide, leadsHome: () => Boolean(phone?.matches && page()?.animate && homeNow()), moving: () => Boolean(moving),
    anew() {
      order = null; opened = 0; settled = false; last = "";
      for (const item of tiles.values()) { const { dataset, style } = item.firstChild.children[1]; delete dataset.drawn; style.removeProperty("--lines"); }
    } });

  node("projectsPageNew")?.addEventListener("click", event => { last = "new"; App.watch.openProject("", { focus: event.detail === 0 }); });
  for (const type of ["pointerdown", "focusin"]) node("projectsPageBody")?.addEventListener(type, () => { settled = true; });
  window.addEventListener("consensio:projects", schedule);
  window.addEventListener("consensio:view-changed", event => {
    if (event.detail?.page !== "projects") return;
    // Back where the person came from.
    if (last && (!document.activeElement || document.activeElement === document.body || !document.activeElement.checkVisibility?.())) {
      (last === "new" ? node("projectsPageNew") : tiles.get(last)?.firstChild)?.focus({ preventScroll: true });
    }
  });
  render();
})();
