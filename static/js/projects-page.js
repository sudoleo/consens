// The page Projects (/app/projects): a tile for each project of either kind
// (chat-projects.js), above them the way to begin another. A tile says its
// name and in one word how the project stands. What needs the person comes
// first, then what is at work, what waits, and what was used last. That order is the one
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
  const WORDS = Object.freeze({ needs: "Needs you", works: "Working", waits: "Waiting", done: "Done" });
  const RANK = Object.freeze({ needs: 0, works: 1, waits: 2 });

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
    const list = projects.all().map(project => ({ ...project, state: projects.stateOf(project.id), used: projects.usedAt(project.id) }));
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
  const inTurn = (one, other) => (RANK[one.state] ?? 3) - (RANK[other.state] ?? 3) || other.used - one.used;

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
  function make(id) {
    const item = document.createElement("li"), tile = Object.assign(document.createElement("button"), { type: "button", className: "project-tile" });
    const [name, hint, word, sign] = ["project-tile-name", "project-tile-hint", "project-tile-word", "project-tile-sign"].map(className => Object.assign(document.createElement("span"), { className }));
    // The person's own words, and the app's in the page's language already.
    for (const part of [name, hint, word]) part.dataset.i18nSkip = "";
    name.translate = hint.translate = false;
    sign.setAttribute("aria-hidden", "true");
    tile.append(name, hint, word, sign);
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
  // The widest part of a name that stays on one line, in em: letters get a little smaller before it breaks
  // (tasks.css), and no line begins with its hyphen.
  const ruler = document.createElement("canvas").getContext?.("2d");
  function lettering() {
    const drawn = node("projectsPageTitle");
    if (!ruler || !drawn) return;
    const { fontFamily } = getComputedStyle(drawn);
    // At the size it is read in: larger letters of this typeface are narrower.
    ruler.font = `600 18px ${fontFamily}`;
    // Linux may round every letter to whole pixels, differently at each size: a width would not hold for the smaller one.
    ruler.textRendering = "geometricPrecision";
  }
  // In WebKit even a detached canvas can flush layout on measureText.
  // Read every width before inserting tiles or changing their styles.
  function widths(names) {
    const result = new Map(), measured = new Map();
    if (!ruler || !names.length) return result;
    lettering();
    for (const name of names) {
      let wide = 0;
      for (const word of name.match(/[^\s-]*-*/g) || []) {
        if (!word) continue;
        if (!measured.has(word)) measured.set(word, ruler.measureText(word).width);
        wide = Math.max(wide, measured.get(word));
      }
      if (wide) result.set(name, (wide / 18).toFixed(2));
    }
    return result;
  }
  const titleOf = item => item.firstChild.firstChild;
  // Only a part that finds no room in the smallest letters either (.9375rem) is parted itself.
  function part() {
    const some = tiles.size && titleOf(tiles.values().next().value);
    if (!some?.clientWidth) return;
    const least = .9375 * parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.02;
    const room = (some.clientWidth - parseFloat(getComputedStyle(some).paddingRight)) / least;
    for (const item of tiles.values()) titleOf(item).classList.toggle("has-long-word", Number(titleOf(item).style.getPropertyValue("--widest")) > room);
  }
  // Right after a start the computers have not said yet how their projects stand: the order is open for this long, or
  // until a hand is on the page.
  const SETTLES_MS = 4000;
  const ready = () => !App.connect || (!["idle", "loading"].includes(App.connect.status()) && App.connectTasks?.heard?.() !== false);
  let watched = null;
  function dress(item, { name, hint, state, used }, wide) {
    const [title, more, word, sign] = item.firstChild.children;
    const about = App.t("Project options: {name}", { name: [name, hint].filter(Boolean).join(" · ") });
    if (item.lastElementChild.getAttribute("aria-label") !== about) item.lastElementChild.setAttribute("aria-label", about);
    if (title.textContent !== name) {
      title.textContent = name;
      title.style.setProperty("--widest", wide || "");
    }
    say(more, hint || "");
    if (more.hidden !== !hint) more.hidden = !hint;
    say(word, state ? App.t(WORDS[state]) : dayOf(used));
    if (item.dataset.state === state) return;
    item.dataset.state = state;
    sign.classList.toggle("spinner", state === "works");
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
    // Returning to the grid usually changes no name. Reading a font or
    // width while it is being revealed would lay out every tile again.
    const renamed = list.filter(({ id, name }) => !tiles.has(id) || titleOf(tiles.get(id)).textContent !== name);
    const sizes = widths(renamed.map(item => item.name));
    order.forEach((id, index) => {
      const item = tiles.get(id) || make(id);
      dress(item, here.get(id), sizes.get(here.get(id).name));
      if (body.children[index] !== item) body.insertBefore(item, body.children[index] || null);
    });
    node("projectsPageEmpty")?.toggleAttribute("hidden", Boolean(order.length) || !projects.heard());
    if (typeof ResizeObserver !== "function") part();
    else if (renamed.length) {
      // A renamed tile may need hyphenation even if the grid did not resize.
      watched?.unobserve(body);
      watched ||= new ResizeObserver(part);
      watched.observe(body);
    }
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
  const destination = () => {
    const home = !App.runRegistry?.opening?.() && !document.body.matches(".is-hero, .temporary-chat") && homeNow();
    // The project chat is the project where it opens in place of the page.
    return home && App.watch.projectChat?.(home) !== App.connectTasks.front() ? home : "";
  };
  if (back) {
    const sync = () => {
      const shown = Boolean(destination());
      if (back.hidden === shown) back.hidden = !shown;
    };
    back.addEventListener("click", () => {
      const home = destination();
      if (home) App.watch.openProject(home, { restore: true });
    });
    window.addEventListener("consensio:projects", sync);
    window.addEventListener("consensio:view-changed", sync);
    window.matchMedia?.("(min-width: 1200px)").addEventListener?.("change", sync);
    window.addEventListener("consensio:run-registry-change", event => {
      if (["visible", "visible-cleared", "opening", "opening-failed", "saved-view", "conversation-selected", "cleared"].includes(event.detail?.type)) sync();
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
    anew() { order = null; opened = 0; settled = false; last = ""; } });

  // Measured in the letters the page is drawn in.
  document.fonts?.ready?.then(() => {
    if (!tiles.size) return;
    const titles = [...tiles.values()].map(titleOf);
    const sizes = widths(titles.map(title => title.textContent));
    for (const title of titles) title.style.setProperty("--widest", sizes.get(title.textContent) || "");
    part();
  });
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
