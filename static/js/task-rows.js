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
//   list(host, groups, { state(task), signed(key) })  one line for each: its
//                       name and that word, which is only read out where its sign
//                       says it. In a group that is `signed` the signs have a
//                       column before the names. `below(task, row, quiet)` fills
//                       what stands under a line; `quiet`: without motion, for it
//                       lies above what is being read
//     .draw(found, groups?, { enter }?)  found: {key: [task]}, tasks as in
//                       connect-tasks.js and besides "seen" (ended today, looked
//                       at) and "rest" (nothing has gone on there for longer).
//                       `groups` in place of those before. New rows come in one
//                       after the other: those after the first draw, or with
//                       `enter` those of the first as well
//     .step(ids)        only what these are doing has changed
//   word(task)          the one word for how it stands
//   given(chat)         a chat that a project chat began, as a task
//   left(id)            whether changes of this task are only in its copy and wait for the person's click
//   changes(button, id, title, there?)   the way to them, as long as they wait: the button itself, a new one for
//                       null, and null once nothing waits. Whoever asks puts it where it stands
//   tally(button, tasks) one line for all of them: what is going on, and the sign
//                       for it. counter() makes such a button
//   swap(node, words)   other words in the place of those that stand there
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  function say(node, words) {
    if (node.textContent !== words) node.textContent = words;
  }

  const still = () => App.motion?.reduced?.() || document.hidden;
  const timed = (name, curve) => ({ duration: App.motion?.ms?.(name) ?? 200, easing: App.motion?.ease?.(curve) || "ease-out" });

  // The words before go out over the new ones, in the same place. Nothing reads them out, and nothing makes room.
  function swap(node, words) {
    if (node.textContent === words) return;
    const before = node.textContent, seen = before && node.isConnected && node.animate && !still() && node.getClientRects().length > 0;
    const was = seen ? Object.assign(node.cloneNode(true), { inert: true, className: `${node.className} is-going` }) : null;
    node.parentNode?.querySelector(".is-going")?.remove();
    node.textContent = words;
    if (!was) return;
    was.setAttribute("aria-hidden", "true");
    node.after(was);
    was.animate([{ opacity: 1 }, { opacity: 0 }], { ...timed("state", "standard"), fill: "both" }).finished.catch(() => {}).then(() => was.remove());
    node.animate([{ opacity: 0 }, { opacity: 1 }], timed("state", "standard"));
  }

  // How it stands, as the sign before or after its name shows it.
  const LOOKS = { running: "works", asking: "needs", failed: "fails", queued: "waits", later: "waits", stopped: "stopped", done: "done" };
  const looks = ({ state, how = state, left: waits }) => (waits && how === "done" ? "needs" : LOOKS[how] || "");
  // What the sign says already is not written beside it as well.
  const SILENT = ["works", "done"];
  const CHEVRON = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.5L9.5 7 5 11.5"/></svg>';
  const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.3 3.2L13 4.6"/></svg>';

  function setSign(sign, look) {
    if (sign.dataset.look === look) return;
    const first = sign.dataset.look === undefined, before = [...sign.children];
    sign.dataset.look = look;
    const glyph = element("span", look === "works" ? "spinner" : `tasks-glyph${look && ` is-${look}`}`);
    if (look === "done") glyph.innerHTML = TICK;
    const moves = !first && sign.isConnected && glyph.animate && !still();
    sign.append(glyph);
    if (!moves) { for (const one of before) one.remove(); return; }
    for (const one of before) one.animate([{ opacity: getComputedStyle(one).opacity }, { opacity: 0 }], { ...timed("state", "standard"), fill: "both" }).finished.catch(() => {}).then(() => one.remove());
    glyph.animate([{ opacity: 0, scale: .6 }, { opacity: 1, scale: 1 }], timed("state", "out"));
  }

  // Its computer says so with the entry of the chat (connect/frames.mjs leftIn).
  const WORKS = ["running", "queued", "later"];
  const left = id => (window.bookmarksData || []).find(item => item?.id === id)?.task?.left === true && !WORKS.includes(App.connectTasks.get(id)?.state);
  function changes(button, id, title, there = left(id)) {
    if (!there) { button?.remove(); return null; }
    if (!button) {
      button = Object.assign(element("button", "task-changes"), { type: "button", textContent: App.t("Changes waiting") });
      button.setAttribute("data-i18n-skip", "");
      button.insertAdjacentHTML("beforeend", CHEVRON);
      button.addEventListener("click", () => App.connectPanel.openChanges(button._chat));
    }
    button._chat = id;
    const label = App.t("Changes waiting: {chat}", { chat: title || App.t("New chat") });
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    return button;
  }

  // In line for want of memory, or to spare the computer: the user can let it begin all the same.
  const waits = task => task?.state === "queued" && ["memory", "easy"].includes(task.short);

  function list(host, groups, { state: stands = null, signed = () => false, below = null } = {}) {
    let drawn = false;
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
      const made = { row, sign, name, words, mark, time, stop, go, changes: null, state: "", plan: "" };
      rows.set(id, made);
      return made;
    }

    function draw(task) {
      const made = rowOf(task.id);
      const works = task.state === "running" || task.state === "queued";
      if (made.state !== task.state) {
        made.state = task.state;
        made.row.dataset.state = task.state;
        if (!stands) made.sign.className = task.state === "running" ? "tasks-sign spinner" : "tasks-sign";
        made.stop.hidden = !works;
      }
      const look = stands ? looks(task) : "";
      if (stands) {
        made.row.dataset.look = look;
        setSign(made.sign, look);
      }
      const later = App.planLater?.button(task);
      made.go.hidden = Boolean(stands) || !later && !waits(task) && !App.connectTasks.canResume(task);
      say(made.go, later?.label || App.t(waits(task) ? "Start anyway" : "Continue"));
      made.row.classList.toggle("has-time", Boolean(later) && !stands);
      made.words.classList.toggle("is-uncertain", task.code === "session_uncertain");
      say(made.name, task.title || App.t("New chat"));
      say(made.words, stands ? "" : ["seen", "rest"].includes(task.state) ? task.gist : App.connectTasks.line(task));
      if (stands) {
        const silent = (SILENT.includes(look) || task.left === true) && stands(task) === word(task);
        // Words that were only read out do not fade.
        if (silent || made.time.classList.contains("is-silent")) say(made.time, stands(task)); else swap(made.time, stands(task));
        made.time.classList.toggle("is-silent", silent);
      } else say(made.time, task.state === "running" ? App.connectTasks.age(task) : task.state === "rest" ? App.inbox?.when(task.ended) || "" : task.ended && !task.later ? App.format.time(task.ended) : "");
      made.changes = changes(made.changes, task.id, made.name.textContent);
      if (made.changes && made.changes.parentNode !== made.row) made.row.append(made.changes);
      if (below) {
        const restore = made.row.isConnected ? App.chatScroll?.preserveAbove?.(made.row, made.row.nextElementSibling) : null;
        below(task, made.row, Boolean(restore));
        restore?.();
      }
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
      const section = element("section", `tasks-section${stands ? " tasks-brief" : ""}${signed(key) ? " is-signed" : ""}`);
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

    function show(found, now = groups, { enter = false } = {}) {
      groups = now;
      const fresh = [], had = new Set(rows.keys());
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
          if (!had.has(task.id)) fresh.push(row);
          if (made.list.children[index] === row) return;
          const focused = row.contains(document.activeElement) ? document.activeElement : null;
          made.list.insertBefore(row, made.list.children[index] || null);
          focused?.focus({ preventScroll: true });
          moved = true;
        });
      }
      for (const [id, made] of rows) if (!wanted.has(id)) { made.row.remove(); rows.delete(id); moved = true; }
      if (moved) glide(before);
      if (drawn || enter) come(fresh);
      drawn = true;
      return wanted.size;
    }

    // One after the other, the last of many not later than the first ones have come.
    function come(fresh) {
      if (still()) return;
      const { duration, easing } = timed("layer", "out"), step = Math.min(duration / 6, duration / Math.max(1, fresh.length - 1));
      fresh.forEach((row, index) => row.animate?.([{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "0 0" }], { duration, easing, delay: index * step, fill: "backwards" }));
    }

    function glide(before) {
      if (still()) return;
      const moves = [];
      for (const [id, made] of rows) {
        const by = before.has(id) ? before.get(id) - made.row.getBoundingClientRect().top : 0;
        if (Math.abs(by) >= 1) moves.push([made.row, by]);
      }
      for (const [row, by] of moves) row.animate?.([{ transform: `translateY(${by}px)` }, { transform: "none" }], timed("layer", "out"));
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
    const { pictures, decided } = task, now = App.connectTasks.get(id), waits = left(id) ? { left: true } : {};
    if (now) return { ...now, ...waits, pictures, decided, ...(now.state === "done" ? { state: "rest", how: "done" } : {}) };
    const there = App.connect.devices().find(device => device.id === App.connect.chat(id)?.device)?.online;
    if (task.state === "running" && there && !App.connectTasks.heard()) return { id, title, pictures, decided, state: "running", plan: "", since: Date.parse(task.begun) || 0, ended: 0 };
    return { id, title, ...waits, pictures, decided, state: "rest", how: task.state === "running" ? "" : task.state, code: task.code, plan: "", ended: 0 };
  }

  // ---- One line for many ---------------------------------------------------------------

  function counter(rows) {
    const button = Object.assign(element("button", "tasks-count"), { type: "button" }), sign = element("span", "tasks-count-sign"), words = element("span", "tasks-count-words");
    sign.setAttribute("aria-hidden", "true");
    words.setAttribute("data-i18n-skip", "");
    button.append(sign, words);
    button.insertAdjacentHTML("beforeend", CHEVRON);
    button.setAttribute("aria-controls", rows);
    button.setAttribute("aria-expanded", "false");
    return button;
  }
  const some = (count, one, many) => App.t(count === 1 ? one : many, { count });
  function tally(button, tasks) {
    const of = (...states) => tasks.filter(({ state, how = state }) => states.includes(how)).length;
    const running = of("running"), waiting = of("queued", "later"), asking = of("asking"), done = of("done");
    const [look, line] = running ? ["works", some(running + waiting, "Working on 1 thing", "Working on {count} things")]
      : waiting ? ["waits", some(waiting, "1 thing waiting", "{count} things waiting")]
        : asking ? ["needs", some(asking, "1 thing needs you", "{count} things need you")]
          : done === tasks.length ? (tasks.some(task => task.left) ? ["needs", some(done, "1 thing done, changes waiting", "{count} things done, changes waiting")] : ["done", some(done, "1 thing done", "{count} things done")])
            : [of("failed") ? "fails" : of("stopped") === tasks.length ? "stopped" : "", (tasks.length === 1 && word(tasks[0])) || App.t("{done} of {total} done", { done, total: tasks.length })];
    setSign(button.firstChild, look);
    swap(button.querySelector(".tasks-count-words"), line);
  }

  // A plan that is free again gives its tasks their button without a change on the computer.
  function whenFree(tasks, run) {
    const next = Math.min(...tasks.map(App.connectTasks.freeAt).filter(at => at > Date.now()));
    return Number.isFinite(next) ? setTimeout(run, Math.min(next - Date.now() + 500, 3600000)) : 0;
  }

  App.taskRows = Object.freeze({ list, seen, sorted, whenFree, CONTINUE, word, given, left, changes, counter, tally, swap });
})();
