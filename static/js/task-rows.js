// App.taskRows: chats in groups by how they stand, a row for each that opens
// its chat, on the pages Tasks (tasks-page.js) and Project (project-page.js)
// and under an answer of a project chat (order-tasks.js). Rows are kept and
// only what changed is written, so a list that moves on does not flicker under
// the reader's eyes.
//
//   list(host, groups)  groups: [[key, heading, action?]], in their order.
//                       action: { label, for(tasks), run(tasks) }: a button
//                       beside the heading, for those of its tasks `for` names
//                       no heading, no section head; a node stands there itself
//   list(host, groups, { state(task) })  one line for each: its name and that
//                       word
//     .draw(found, groups?)  found: {key: [task]}, tasks as in connect-tasks.js
//                       and besides "seen" (ended today, looked at) and "rest"
//                       (nothing has gone on there for longer). `groups` in
//                       place of those before
//     .step(ids)        only what these are doing has changed
//   word(task)          the one word for how it stands
//   given(chat)         a chat that a project chat began, as a task
//   progress(tasks)     how many of those are done, "" for a single one
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  function say(node, words) {
    if (node.textContent !== words) node.textContent = words;
  }

  // In line for want of memory, or to spare the computer: the user can let it begin all the same.
  const waits = task => task?.state === "queued" && ["memory", "easy"].includes(task.short);

  function list(host, groups, { state: stands = null } = {}) {
    const rows = new Map();
    const sections = new Map();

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
      go.addEventListener("click", () => (waits(App.connectTasks.get(id)) ? App.connectTasks.begin : App.planLater?.button(App.connectTasks.get(id))?.run || App.connectTasks.resume)(id));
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
      made.go.hidden = Boolean(stands) || !later && !waits(task) && !App.connectTasks.canResume(task);
      say(made.go, later?.label || App.t(waits(task) ? "Start anyway" : "Continue"));
      made.row.classList.toggle("has-time", Boolean(later) && !stands);
      made.words.classList.toggle("is-uncertain", task.code === "session_uncertain");
      say(made.name, task.title || App.t("New chat"));
      say(made.words, stands ? "" : ["seen", "rest"].includes(task.state) ? task.gist : App.connectTasks.line(task));
      say(made.time, stands ? stands(task) : task.state === "running" ? App.connectTasks.age(task) : task.state === "rest" ? App.inbox?.when(task.ended) || "" : task.ended && !task.later ? App.format.time(task.ended) : "");
      if (made.plan !== task.plan) {
        made.plan = task.plan;
        made.mark.replaceChildren(...(App.connect.PROVIDERS[task.plan] ? [App.createModelMark(App.connect.PROVIDERS[task.plan].family)] : []));
      }
      if (!made.go.hidden) {
        const label = later ? `${later.label}: ${made.name.textContent}` : waits(task) ? App.t("Start “{chat}” anyway", { chat: made.name.textContent }) : App.t("Continue “{chat}”", { chat: made.name.textContent });
        if (made.go.getAttribute("aria-label") !== label) made.go.setAttribute("aria-label", label);
      }
      if (works) {
        const label = App.t("Stop “{chat}”", { chat: made.name.textContent });
        if (made.stop.getAttribute("aria-label") !== label) made.stop.setAttribute("aria-label", label);
      }
      return made.row;
    }

    function sectionOf([key, label, action]) {
      if (sections.has(key)) return sections.get(key);
      const section = element("section", `tasks-section${stands ? " tasks-brief" : ""}`);
      section.dataset.group = key;
      const list = element("ul", "tasks-list");
      const head = element("div", "tasks-section-head");
      if (label instanceof Node) section.append(label);
      else if (label) {
        const heading = element("h2", "tasks-heading");
        heading.id = `${host.id}-${key}`;
        heading.textContent = label;
        section.setAttribute("aria-labelledby", heading.id);
        head.append(heading);
        section.append(head);
      }
      section.append(list);
      const made = { section, list, all: null, found: [] };
      if (action) {
        made.all = element("button", "connect-btn is-quiet is-small tasks-go tasks-go-all");
        made.all.type = "button";
        made.all.textContent = action.label;
        made.all.addEventListener("click", () => action.run(action.for(made.found)));
        head.append(made.all);
      }
      sections.set(key, made);
      return made;
    }

    // Moved only where it does not stand yet: what is taken out of the page loses its focus.
    function arrange() {
      const wanted = groups.map(group => sectionOf(group).section);
      for (const [key, made] of sections) if (!wanted.includes(made.section)) { made.section.remove(); sections.delete(key); }
      wanted.forEach((section, index) => { if (host.children[index] !== section) host.insertBefore(section, host.children[index] || null); });
    }

    function show(found, now = groups) {
      groups = now;
      // Where they stood is asked only when one of them moves.
      const still = groups.every(group => {
        const { children } = sectionOf(group).list, tasks = found[group[0]];
        return children.length === tasks.length && tasks.every((task, index) => children[index] === rows.get(task.id)?.row);
      });
      const before = still ? new Map() : new Map([...rows].filter(([, made]) => made.row.isConnected).map(([id, made]) => [id, made.row.getBoundingClientRect().top]));
      const wanted = new Set();
      let moved = false;
      arrange();
      for (const group of groups) {
        const made = sectionOf(group), tasks = made.found = found[group[0]];
        if (made.all) made.all.hidden = group[2].for(tasks).length < (group[2].from || 2);
        made.section.hidden = !tasks.length;
        tasks.forEach((task, index) => {
          wanted.add(task.id);
          const row = draw(task);
          if (made.list.children[index] === row) return;
          const focused = row.contains(document.activeElement) ? document.activeElement : null;
          made.list.insertBefore(row, made.list.children[index] || null);
          focused?.focus({ preventScroll: true });
          moved = true;
        });
      }
      for (const [id, made] of rows) if (!wanted.has(id)) { made.row.remove(); rows.delete(id); moved = true; }
      if (moved) glide(before);
      return wanted.size;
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

    return Object.freeze({ draw: show,
      step(ids) { for (const id of ids) if (rows.has(id) && App.connectTasks.get(id)) draw(App.connectTasks.get(id)); } });
  }

  // What ended today and was looked at already: still what the day brought.
  // Without a first line its last answer was stopped or failed.
  function seen(items) {
    const today = new Date().setHours(0, 0, 0, 0);
    return items.map(item => ({ id: item.id, state: "seen", title: item.title || item.query || "", plan: App.connect.author(item.id),
      ended: App.chatList?.toTime(item.timestamp) || 0, gist: App.connectTasks.gist(item.id) })).filter(item => item.ended >= today && item.gist);
  }

  const CONTINUE = { label: "Continue all", for: tasks => tasks.filter(App.connectTasks.canResume), run: tasks => tasks.forEach(task => App.connectTasks.resume(task.id)) };

  // The tasks by what they need, each in the order they are read in.
  function sorted(tasks) {
    const by = state => tasks.filter(task => state.includes(task.state));
    return {
      you: by(["asking", "failed"]).sort((a, b) => (b.ended || Infinity) - (a.ended || Infinity) || 0),
      running: by(["running"]).sort((a, b) => b.since - a.since),
      queued: [...by(["queued"]).sort((a, b) => a.since - b.since), ...by(["later"]).sort((a, b) => a.later - b.later)],
      done: by(["done", "seen"]).sort((a, b) => b.ended - a.ended),
    };
  }

  // What it needs, not what it does. The same everywhere, and on the phone's lock screen.
  const LIMITS = ["limit_reached", "quota"];
  const WORDS = { asking: "Needs you", failed: "Failed", running: "Working", queued: "Waiting", later: "Waiting", stopped: "Stopped", done: "Done" };
  const word = ({ state, how = state, code }) => App.t(how === "failed" && LIMITS.includes(code) ? "Limit reached" : WORDS[how] || "");

  // What its computer says of it now comes first. Once somebody has read how it ended, its entry still knows (`how`).
  // One that was at work goes on until the computer says otherwise; of one whose computer is away nobody knows.
  function given({ id, title, task }) {
    const now = App.connectTasks.get(id);
    if (now) return now.state === "done" ? { ...now, state: "rest", how: "done" } : now;
    const there = App.connect.devices().find(device => device.id === App.connect.chat(id)?.device)?.online;
    if (task.state === "running" && there && !App.connectTasks.heard()) return { id, title, state: "running", plan: "", since: Date.parse(task.begun) || 0, ended: 0 };
    return { id, title, state: "rest", how: task.state === "running" ? "" : task.state, code: task.code, plan: "", ended: 0 };
  }
  function progress(tasks) {
    const count = tasks.length, done = tasks.filter(task => task.how === "done").length;
    return count < 2 ? "" : done === count ? App.t("All {count} done", { count }) : App.t("{done} of {total} done", { done, total: count });
  }

  // A plan that is free again gives its tasks their button without a change on the computer.
  function whenFree(tasks, run) {
    const next = Math.min(...tasks.map(App.connectTasks.freeAt).filter(at => at > Date.now()));
    return Number.isFinite(next) ? setTimeout(run, Math.min(next - Date.now() + 500, 3600000)) : 0;
  }

  App.taskRows = Object.freeze({ list, seen, sorted, whenFree, CONTINUE, word, given, progress });
})();
