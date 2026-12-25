// The page Tasks (/app/tasks): everything the user's computers work on, in
// one list (docs/connect.md, "Many tasks at once"): what waits for the
// person, what runs, what is in line, what is done today. The tasks and
// their words come from connect-tasks.js; watch.js puts the page in the
// chat's place. A row opens its chat. Rows are kept and only what changed is
// written, so a list that moves on does not flicker under the reader's eyes.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SHOWN_DONE = 20;
  const REMEMBERED = "consensio.planTasks.v1";
  const GROUPS = [["you", "Waiting for you"], ["running", "Running"], ["queued", "Up next"], ["done", "Done"]];
  const rows = new Map();
  const sections = new Map();
  let frame = 0;
  let waiting = 0;
  // The rows to write anew where only a step changed, null for the whole page.
  let stepped = null;

  const page = () => document.getElementById("tasksPage");
  const body = () => document.getElementById("tasksPageBody");
  const isOpen = () => Boolean(page() && !page().hidden);

  // What ended today and was looked at already: still what the day brought.
  function earlier(known) {
    const today = new Date().setHours(0, 0, 0, 0);
    return (window.bookmarksData || []).filter(item => App.connect.chat(item?.id) && !known.has(item.id) && !App.connect.isTemporary(item.id))
      .map(item => ({ id: item.id, state: "seen", title: item.title || item.query || "", plan: App.connect.author(item.id),
        ended: App.chatList?.toTime(item.timestamp) || 0, gist: App.connectTasks.gist(item.id) }))
      // Without a first line its last answer was stopped or failed.
      .filter(item => item.ended >= today && item.gist);
  }

  function lists() {
    const tasks = App.connectTasks.connected() ? App.connectTasks.all() : [];
    const by = state => tasks.filter(task => state.includes(task.state));
    const known = new Set(tasks.map(task => task.id));
    return {
      you: by(["asking", "failed"]).sort((a, b) => (b.ended || Infinity) - (a.ended || Infinity) || 0),
      running: by(["running"]).sort((a, b) => b.since - a.since),
      queued: [...by(["queued"]).sort((a, b) => a.since - b.since), ...by(["later"]).sort((a, b) => a.later - b.later)],
      done: App.connectTasks.connected() ? [...by(["done"]), ...earlier(known)].sort((a, b) => b.ended - a.ended).slice(0, SHOWN_DONE) : [],
    };
  }

  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  function say(node, words) {
    if (node.textContent !== words) node.textContent = words;
  }

  function rowOf(id) {
    if (rows.has(id)) return rows.get(id);
    const row = element("li", "tasks-row");
    row.dataset.taskId = id;
    const open = element("button", "tasks-open");
    open.type = "button";
    const sign = element("span", "tasks-sign");
    sign.setAttribute("aria-hidden", "true");
    const copy = element("span", "tasks-copy");
    const name = element("span", "tasks-name");
    const words = element("span", "tasks-words");
    copy.append(name, words);
    const mark = element("span", "tasks-mark");
    mark.setAttribute("aria-hidden", "true");
    const time = element("span", "tasks-time");
    for (const node of [name, words, time]) node.setAttribute("data-i18n-skip", "");
    open.append(sign, copy, mark, time);
    const stop = element("button", "tasks-stop");
    stop.type = "button";
    const go = element("button", "connect-btn is-quiet is-small tasks-go");
    go.type = "button";
    go.textContent = "Continue";
    row.append(open, stop, go);
    go.addEventListener("click", () => (App.planLater?.button(App.connectTasks.get(id))?.run || App.connectTasks.resume)(id));
    open.addEventListener("click", () => window.openBookmark?.(id));
    stop.addEventListener("click", () => App.connectTasks.stop(id));
    const made = { row, sign, name, words, mark, time, stop, go, state: "", plan: "" };
    rows.set(id, made);
    return made;
  }

  function draw(task) {
    const made = rowOf(task.id);
    const works = task.state === "running" || task.state === "queued";
    if (made.state !== task.state) {
      made.state = task.state;
      made.row.dataset.state = task.state;
      made.sign.className = task.state === "running" ? "tasks-sign spinner" : "tasks-sign";
      made.stop.hidden = !works;
    }
    const later = App.planLater?.button(task);
    made.go.hidden = !later && !App.connectTasks.canResume(task);
    say(made.go, later?.label || App.t("Continue"));
    made.row.classList.toggle("has-time", Boolean(later));
    say(made.name, task.title || App.t("New chat"));
    say(made.words, task.state === "seen" ? task.gist : App.connectTasks.line(task));
    say(made.time, task.state === "running" ? App.connectTasks.age(task) : task.ended && !task.later ? App.format.time(task.ended) : "");
    if (made.plan !== task.plan) {
      made.plan = task.plan;
      made.mark.replaceChildren(...(App.connect.PROVIDERS[task.plan] ? [App.createModelMark(App.connect.PROVIDERS[task.plan].family)] : []));
    }
    if (!made.go.hidden) {
      const label = later ? `${later.label}: ${made.name.textContent}` : App.t("Continue “{chat}”", { chat: made.name.textContent });
      if (made.go.getAttribute("aria-label") !== label) made.go.setAttribute("aria-label", label);
    }
    if (works) {
      const label = App.t("Stop “{chat}”", { chat: made.name.textContent });
      if (made.stop.getAttribute("aria-label") !== label) made.stop.setAttribute("aria-label", label);
    }
    return made.row;
  }

  function sectionOf(key, label) {
    if (sections.has(key)) return sections.get(key);
    const section = element("section", "tasks-section");
    const heading = element("h2", "tasks-heading");
    heading.id = `tasks-${key}`;
    heading.textContent = label;
    section.setAttribute("aria-labelledby", heading.id);
    const list = element("ul", "tasks-list");
    const head = element("div", "tasks-section-head");
    head.append(heading);
    section.append(head, list);
    const made = { section, list, all: null };
    if (key === "you") {
      made.all = element("button", "connect-btn is-quiet is-small tasks-go tasks-go-all");
      made.all.type = "button";
      made.all.textContent = "Continue all";
      made.all.addEventListener("click", () => App.connectTasks.all().filter(App.connectTasks.canResume).forEach(task => App.connectTasks.resume(task.id)));
      head.append(made.all);
    }
    sections.set(key, made);
    body().append(section);
    return made;
  }

  // What is left of each plan, of the computer that has it at hand.
  function left() {
    return App.connect.allowed().map(plan => {
      const device = App.connect.devices().find(item => item.online && App.connect.leftOf(item, plan));
      return device ? `${App.connect.PROVIDERS[plan].name} ${App.connect.leftOf(device, plan).words}` : "";
    }).filter(Boolean).join(" · ");
  }

  function render(steps = null) {
    frame = 0;
    stepped = new Set();
    if (!isOpen() || !body()) return;
    if (steps) {
      for (const id of steps) if (rows.has(id) && App.connectTasks.get(id)) draw(App.connectTasks.get(id));
      return;
    }
    const found = lists();
    // Where they stood is asked only when one of them moves.
    const still = GROUPS.every(([key, label]) => {
      const { children } = sectionOf(key, label).list;
      return children.length === found[key].length && found[key].every((task, index) => children[index] === rows.get(task.id)?.row);
    });
    const before = still ? new Map() : new Map([...rows].filter(([, made]) => made.row.isConnected).map(([id, made]) => [id, made.row.getBoundingClientRect().top]));
    const wanted = new Set();
    let moved = false;
    for (const [key, label] of GROUPS) {
      const { section, list, all } = sectionOf(key, label);
      if (all) all.hidden = found[key].filter(App.connectTasks.canResume).length < 2;
      section.hidden = !found[key].length;
      found[key].forEach((task, index) => {
        wanted.add(task.id);
        const row = draw(task);
        if (list.children[index] === row) return;
        const focused = row.contains(document.activeElement) ? document.activeElement : null;
        list.insertBefore(row, list.children[index] || null);
        focused?.focus({ preventScroll: true });
        moved = true;
      });
    }
    for (const [id, made] of rows) if (!wanted.has(id)) { made.row.remove(); rows.delete(id); moved = true; }
    if (moved) glide(before);
    // A plan that is free again gives its tasks their button without a change on the computer.
    clearTimeout(waiting);
    const next = Math.min(...found.you.map(App.connectTasks.freeAt).filter(at => at > Date.now()));
    if (Number.isFinite(next)) waiting = setTimeout(schedule, Math.min(next - Date.now() + 500, 3600000));
    const none = !wanted.size;
    document.getElementById("tasksPageEmpty").hidden = !none;
    if (none) say(document.getElementById("tasksPageEmpty"), App.t(emptyWords()));
    say(document.getElementById("tasksPageLeft"), App.connectTasks.connected() ? left() : "");
  }

  function emptyWords() {
    if (App.connectTasks.connected()) {
      const [plan, more] = App.connect.allowed().filter(id => App.connect.devices().some(device => device.providers?.[id] && device.providers[id].state !== "absent"));
      return !plan || more ? "Nothing is running. What Claude and ChatGPT do on your computer shows up here."
        : plan === "claude" ? "Nothing is running. What Claude does on your computer shows up here." : "Nothing is running. What ChatGPT does on your computer shows up here.";
    }
    // Until the account and its computers are known, the page says nothing.
    if (window.__consensioAuthState?.known !== true || ["idle", "loading"].includes(App.connect?.status?.()) && App.connect?.allowed?.().length) return "";
    return "Connect your computer in the settings to give it several tasks at once.";
  }

  function glide(before) {
    if (App.motion?.reduced?.() || document.hidden) return;
    const moves = [];
    for (const [id, made] of rows) {
      const by = before.has(id) ? before.get(id) - made.row.getBoundingClientRect().top : 0;
      if (Math.abs(by) >= 1) moves.push([made.row, by]);
    }
    const options = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
    for (const [row, by] of moves) row.animate?.([{ transform: `translateY(${by}px)` }, { transform: "none" }], options);
  }

  // The way in (index.html #sidebarTasks), how many are open and whether any
  // of them is at work or all wait for the person. This browser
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
    const open = App.connectTasks.all().filter(task => ["running", "queued", "asking"].includes(task.state));
    const count = open.length;
    const works = open.some(task => task.state !== "asking");
    const sign = button.querySelector(".sidebar-tasks-sign");
    sign.classList.toggle("spinner", works);
    sign.classList.toggle("is-waiting", count > 0 && !works);
    const number = document.getElementById("sidebarTasksCount");
    say(number, count ? App.format.number(count) : "");
    const label = !count ? App.t("Tasks")
      : works ? count === 1 ? App.t("Tasks, 1 running") : App.t("Tasks, {count} running", { count }) : count === 1 ? App.t("Tasks, 1 waiting for you") : App.t("Tasks, {count} waiting for you", { count });
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    if (isOpen()) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  // Several changes at once are drawn once, with the next frame.
  function schedule(change = {}) {
    if (change.steps) change.steps.forEach(id => stepped?.add(id));
    else stepped = null;
    if (!change.tick && !change.steps) entry();
    if (!frame && isOpen()) frame = requestAnimationFrame(() => render(stepped));
  }

  function wire() {
    document.getElementById("sidebarTasks")?.addEventListener("click", () => {
      if (window.innerWidth < 1100 && document.querySelector(".sidebar.active")) document.getElementById("sidebarToggleInner")?.click();
      App.watch.openTasks();
    });
    window.addEventListener("consensio:view-changed", () => {
      entry();
      // Drawn before the page fades in, not after it.
      if (isOpen()) render();
      else App.connectTasks.look();
    });
    window.addEventListener("consensio:auth-state", () => schedule());
    App.connectTasks.subscribe(schedule);
    App.connect?.subscribe?.(() => schedule());
    entry();
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire, { once: true });
  else wire();
})();
