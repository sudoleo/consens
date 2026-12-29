// The way in to the page Tasks, in the sidebar: how much is open there, and
// the click. The page itself (tasks-page.js) comes when it is first opened.
// Where the sidebar is an inbox, the row above it leads to All chats instead
// (inbox.css shows one of them, chats-page.js is the page).
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const REMEMBERED = "consensio.planTasks.v1";
  const isOpen = () => document.getElementById("tasksPage")?.hidden === false;
  const chatsOpen = () => document.getElementById("chatsPage")?.hidden === false;
  // On a phone the list is a drawer over the page.
  function closeDrawer() {
    if (window.innerWidth < 1100 && document.querySelector(".sidebar.active")) document.getElementById("sidebarToggleInner")?.click();
  }

  // The way in (index.html #sidebarTasks): its sign says whether something is
  // at work or waits for the person, its name says how many. This browser
  // remembers that there is one: it stands from the first frame then
  // (app-bootstrap.js), instead of pushing the list down once the computers
  // are known.
  function entry() {
    const button = document.getElementById("sidebarTasks");
    if (!button) return;
    const status = App.connect?.status?.();
    const known = App.connect?.allowed?.().length ? status === "ready" : window.__consensioAuthState?.known === true;
    if (known) {
      const shown = App.connectTasks.connected();
      document.documentElement.classList.toggle("has-tasks", shown);
      try {
        if (shown) localStorage.setItem(REMEMBERED, "1");
        else localStorage.removeItem(REMEMBERED);
      } catch (_) { /* no storage */ }
    }
    const tasks = App.connectTasks.all();
    const count = state => tasks.filter(task => task.state === state).length;
    const asking = count("asking"), running = count("running"), queued = count("queued");
    const sign = button.querySelector(".sidebar-tasks-sign");
    sign.classList.toggle("spinner", running > 0 && !asking);
    sign.classList.toggle("is-waiting", asking > 0);
    const words = [
      asking && (asking === 1 ? App.t("1 needs you") : App.t("{count} need you", { count: App.format.number(asking) })),
      running && (running === 1 ? App.t("1 working") : App.t("{count} working", { count: App.format.number(running) })),
      queued && (queued === 1 ? App.t("1 waiting") : App.t("{count} waiting", { count: App.format.number(queued) })),
    ].filter(Boolean).join(" · ");
    const label = words ? App.t("Tasks, {status}", { status: words }) : App.t("Tasks");
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    if (isOpen()) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  function wire() {
    document.getElementById("sidebarTasks")?.addEventListener("click", () => { closeDrawer(); App.watch.openTasks(); });
    document.getElementById("sidebarChats")?.addEventListener("click", () => { closeDrawer(); App.watch.openChats(); });
    document.getElementById("sidebarProjects")?.addEventListener("click", () => { closeDrawer(); App.watch.openProjects(); });
    // A project among the chats (project-rows.js).
    document.getElementById("bookmarksContainer")?.addEventListener("click", event => {
      const project = event.target.closest?.(".project-row")?.dataset.project;
      if (!project) return;
      closeDrawer();
      App.watch.openProject(project, { focus: event.detail === 0 });
    });
    const chats = () => {
      const button = document.getElementById("sidebarChats");
      if (chatsOpen()) button?.setAttribute("aria-current", "page");
      else button?.removeAttribute("aria-current");
      const projects = document.getElementById("sidebarProjects");
      if (document.body.matches(".is-projects-view, .is-project-view")) projects?.setAttribute("aria-current", "page");
      else projects?.removeAttribute("aria-current");
    };
    chats();
    window.addEventListener("consensio:view-changed", () => {
      entry();
      chats();
      if (chatsOpen()) App.chatsPage.render();
      if (document.getElementById("projectsPage")?.hidden === false) App.projectsPage.render();
      if (isOpen()) App.tasksPage.render();
      else App.connectTasks.look();
    });
    window.addEventListener("consensio:auth-state", entry);
    App.connectTasks.subscribe((change = {}) => { if (!change.tick && !change.steps) entry(); });
    App.connect?.subscribe?.(() => entry());
    entry();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire, { once: true });
  else wire();
})();
