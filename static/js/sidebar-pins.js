// =====================================================================
// sidebar-pins.js
// App.sidebarPins: the projects the person put into the sidebar, one row each
// under the entry Projects (index.html #sidebarPins). Which ones, in which
// order and how they stand comes from chat-projects.js. A row opens its
// project as its tile does and has the tile's "…" (project-menu.js).
//
//   render(list, inside)  the rows; `inside`: the project of the open chat, ""
//   reveal(id)            that row comes into sight, where many of them scroll
// Nothing stands in the sidebar while the list is empty.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';
  const DOTS = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18.5" cy="12" r="1.5"/></svg>';
  const WORDS = Object.freeze({ needs: "Needs you", left: "Changes waiting", works: "Working", waits: "Waiting", done: "Done" });

  const rows = new Map();          // id -> its <li>
  let around = "", shown = 0;
  const host = () => document.getElementById("sidebarPins");
  const entry = () => document.getElementById("sidebarProjects");

  function sign(node, state) {
    if ((node.dataset.state || "") === state) return;
    node.dataset.state = state;
    node.classList.toggle("is-waiting", ["needs", "left"].includes(state));
    node.classList.toggle("spinner", state === "works");
    node.innerHTML = state === "done" ? TICK : "";
  }
  function set(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function make(id) {
    const item = document.createElement("li");
    item.className = "sidebar-pin";
    item.dataset.id = id;
    const [open, options] = ["sidebar-tasks-open sidebar-pin-open", "sidebar-pin-options"].map(className => Object.assign(document.createElement("button"), { type: "button", className }));
    const [name, hint, state] = ["sidebar-pin-name", "sidebar-pin-hint", "sidebar-tasks-sign"].map(className => Object.assign(document.createElement("span"), { className }));
    // The person's own words.
    for (const part of [name, hint]) { part.dataset.i18nSkip = ""; part.translate = false; }
    name.dataset.tooltipOverflow = "";
    state.setAttribute("aria-hidden", "true");
    open.append(name, hint, state);
    open.addEventListener("click", event => {
      Promise.resolve(App.watch.openProject(id, { focus: event.detail === 0 })).then(mark, mark);
    });
    options.setAttribute("aria-haspopup", "menu");
    options.setAttribute("aria-expanded", "false");
    options.innerHTML = DOTS;
    const menu = keyboard => App.projectMenu.open(options, id, { overview: true, keyboard, title: name });
    options.addEventListener("click", event => {
      event.stopPropagation();
      menu(event.detail === 0);
    });
    item.addEventListener("contextmenu", event => {
      if (event.target.closest("input")) return;
      event.preventDefault();
      if (options.getAttribute("aria-expanded") !== "true") menu(event.button !== 2);
    });
    item.append(open, options);
    rows.set(id, item);
    return item;
  }

  function dress(item, { name, hint, state }) {
    const [open, options] = item.children, [title, more, mark] = open.children;
    if (title.textContent !== name) title.textContent = name;
    if (more.textContent !== hint) more.textContent = hint;
    if (more.hidden !== !hint) more.hidden = !hint;
    sign(mark, state);
    const full = [name, hint].filter(Boolean).join(" · ");
    set(open, "aria-label", state ? `${full}, ${App.t(WORDS[state])}` : full);
    set(options, "aria-label", App.t("Project options: {name}", { name: full }));
  }

  // Of the page or the chat that is open its project's row has the mark, and the entry only what has no row.
  function mark() {
    const { classList } = document.body, page = classList.contains("is-project-view") ? decodeURIComponent(window.location.hash.slice(1)) : null;
    const open = classList.contains("is-watch-view") ? page : around;
    for (const [id, item] of rows) {
      const button = item.firstElementChild, now = id === open ? (page ? "page" : "true") : null;
      if (button.getAttribute("aria-current") === now) continue;
      if (now) { button.setAttribute("aria-current", now); reveal(id); }
      else button.removeAttribute("aria-current");
    }
    const own = classList.contains("is-projects-view") || (page !== null && !rows.has(page));
    if (own) entry()?.setAttribute("aria-current", "page");
    else entry()?.removeAttribute("aria-current");
  }

  function reveal(id) {
    const list = host(), item = rows.get(id);
    if (!item || list.scrollHeight <= list.clientHeight) return;
    const top = item.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + item.offsetHeight - list.clientHeight;
  }

  // Fewer always fit.
  const FIT = 3;
  function goesOn() {
    const list = host();
    list.classList.toggle("goes-on", rows.size > FIT && list.scrollHeight - list.scrollTop - list.clientHeight > 4);
  }

  function render(list, inside = "") {
    const body = host();
    if (!body) return;
    around = inside;
    const here = new Set(list.map(({ id }) => id)), focused = [...rows.values()].findIndex(item => item.contains(document.activeElement));
    for (const [id, item] of rows) if (!here.has(id)) { item.remove(); rows.delete(id); }
    list.forEach((project, index) => {
      const item = rows.get(project.id) || make(project.id);
      dress(item, project);
      if (body.children[index] !== item) body.insertBefore(item, body.children[index] || null);
    });
    if (body.hidden !== !list.length) body.hidden = !list.length;
    if (here.size !== shown) { shown = here.size; goesOn(); }
    if (!body.onscroll) body.onscroll = goesOn;
    // Taken out by its own "…": the keyboard goes on where the row was.
    if (focused >= 0 && document.activeElement === document.body) {
      (body.children[Math.min(focused, list.length - 1)]?.firstElementChild || entry())?.focus({ preventScroll: true });
    }
    mark();
  }

  window.addEventListener("resize", () => { if (rows.size > FIT) goesOn(); }, { passive: true });
  window.addEventListener("consensio:view-changed", mark);
  // From one project's page to another's the page stays the same.
  window.addEventListener("popstate", () => setTimeout(mark));

  App.sidebarPins = Object.freeze({ render, reveal, sign });
})();
