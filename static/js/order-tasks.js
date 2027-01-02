// App.orderTasks: under an answer of a project chat (docs/connect.md
// "Koordinierender Chat") one line for the tasks that came of the message it
// answers: how many are at work, and at the end how many are done. It opens to
// a row for each, with the pictures it has shown. What a later answer began for
// the same order stands here, too: the computer names the orders a task serves.
// Rows and line from task-rows.js; called by connect-access.js. Loaded with the
// pages Tasks and Project.
//
// Once all of them are done, what the project chat said on the way folds into
// the line as well: of the answers to their results only the last one stays,
// without the line of the result it answers.
//
// The rows stand open by themselves while changes of one of them wait for the
// person's click, and a line that says that one is done has the way there, too.
// So has the last answer in the chat of such a task itself.
//
//   under(body, turn)      `turn`: the saved answer, null while it is written
//   served(chat, order)    the tasks of one order as this page knows them, in
//                          the order they were begun
//   reveal(node)           a folded answer or line is wanted (thread-history.js
//                          stand, chat-search.js)
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const hosts = new Set();
  const opened = new Set();        // orders that the person unfolded
  const closed = new Set();        // and those they closed although changes wait
  const met = new Map();           // order -> its tasks as they were heard of last: one that was put away stays
  const forgotten = new Set();     // tasks whose chat was deleted
  let frame = 0;
  let latest = null;               // the last answer on the page: {body, chat}. Another chat can have taken its place since (connect-access.js _changesOf)
  const written = new WeakSet();   // bodies whose answer this page saw being written
  let waits = false;               // something folds once nobody reads it any more

  // The list of chats says it newest, but may not reach that far back: `known` came with the answer.
  function served(chat, order, known = []) {
    const found = met.get(order) || met.set(order, new Map()).get(order);
    for (const one of known) if (!found.has(one.id) && !forgotten.has(one.id)) found.set(one.id, one);
    for (const item of window.bookmarksData || []) {
      if (item?.task?.by === chat && item.task.serves.includes(order)) found.set(item.id, { id: item.id, title: item.title || item.query || "", task: item.task });
    }
    return [...found.values()].sort((one, other) => (one.task.begun < other.task.begun ? -1 : 1)).map(App.taskRows.given);
  }

  const node = (tag, className) => Object.assign(document.createElement(tag), { className });
  const still = () => App.motion?.reduced?.() || document.hidden;
  const timed = (name, curve) => ({ duration: App.motion?.ms?.(name) ?? 320, easing: App.motion?.ease?.(curve) || "ease-out" });

  // What a task has shown, small under its line: the newest two, "+N" on the last for the others. A click opens
  // that one and pages through all of them. The pictures are files of the task's chat.
  const TILES = 2;
  function pictures({ id: chat, title, pictures: all = [] }, line, quiet) {
    const holder = line._pictures, key = all.map(one => one.id).join();
    // One that could not be loaded is asked for again once its computer is back.
    const broken = holder?.querySelector(".is-failed") && App.connect.devices().find(device => device.id === App.connect.chat(chat)?.device)?.online;
    if (holder ? holder._key === key && !broken : !key) return;
    if (!key) { holder.remove(); delete line._pictures; return; }
    const row = holder || node("div", "task-pictures"), more = all.length - TILES;
    row._key = key;
    const gallery = all.map(({ id, width, height, title: said, svg }) => ({ fileId: id, name: "picture", mime: svg ? "image/svg+xml" : "image/png", title: said || title, width, height, removable: false, ...(svg ? { picture: "svg" } : {}) }));
    const among = id => ({ gallery, index: gallery.findIndex(one => one.fileId === id) });
    const tiles = all.slice(-TILES).map(one => {
      const kept = [...row.children].find(tile => tile._picture.fileId === one.id && !tile.classList.contains("is-failed"));
      return kept ? Object.assign(kept, { _among: among }) : App.agentWorkspace.pictureTile(chat, { ...one, title: one.title || title }, among, all);
    });
    tiles.forEach((tile, index) => {
      const last = more > 0 && index === tiles.length - 1;
      tile.toggleAttribute("data-row-more", last);
      if (last) tile.style.setProperty("--row-more", `"+${more}"`); else tile.style.removeProperty("--row-more");
    });
    const fresh = tiles.filter(tile => tile.parentNode !== row), moves = !quiet && line.isConnected && !still();
    row.replaceChildren(...tiles);
    if (holder) { if (moves) for (const tile of fresh) tile.animate?.([{ opacity: 0 }, { opacity: 1 }], timed("state", "out")); return; }
    line._pictures = row;
    line.append(row);
    if (moves) slide([row], false, () => {});
  }

  // The question of the task, or what was answered (order-asks.js), and then its pictures.
  function below(task, line, quiet) {
    App.orderAsks?.row(task, line, quiet);
    pictures(task, line, quiet);
  }

  let serial = 0;
  function make(turn) {
    const box = node("div", "order-tasks"), rows = Object.assign(node("div", "order-rows"), { hidden: true });
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", App.t("Tasks"));
    rows.id = `order-rows-${++serial}`;
    const count = App.taskRows.counter(rows.id);
    box.append(count, rows);
    // `open`: its rows are there. `folded`: the answers on the way are not.
    const host = { node: box, count, rows, body: null, turn, open: false, folded: null, drawn: false, list: App.taskRows.list(rows, [["open", ""]], { state: App.taskRows.word, signed: () => true, below }) };
    count.addEventListener("click", () => {
      const [from, to] = host.open ? [opened, closed] : [closed, opened];
      from.delete(turn.id);
      to.add(turn.id);
      draw(host, { asked: true });
    });
    hosts.add(host);
    return host;
  }

  // The answers to nothing but results of these tasks, in their order. The one that is being written is the last: of
  // that only the line above it goes, which says whose result it answers.
  function answers(host, tasks) {
    const start = host.body.closest(".thread-history-turn"), ids = new Set(tasks.map(task => task.id));
    const mine = question => question?._letters?.length > 0 && question._letters.every(({ id, state }) => state && ids.has(id));
    const found = [];
    for (let turn = start?.nextElementSibling; turn; turn = turn.nextElementSibling) {
      if (mine(turn.querySelector(":scope > .thread-history-question"))) found.push(turn);
    }
    const now = document.getElementById("threadAsk");
    const last = start && now && !now.hidden && mine(now) ? now : found.pop()?.querySelector(":scope > .thread-history-question");
    // One that broke off still says so, and what the person wrote into one, with the tasks that came of it, is an order of its own.
    return [...found.filter(turn => !turn.querySelector(":scope > .thread-history-question")._spoken && !turn.querySelector(":scope > .thread-history-answer > .agent-review-note, .agent-hold-card, .order-tasks")), last?.querySelector(":scope > .thread-watch-run")].filter(Boolean);
  }

  const stands = (turn, tasks) => opened.has(turn.id) || (!closed.has(turn.id) && tasks.some(task => task.left));

  const partsOf = order => [...document.querySelectorAll("[data-order]")].filter(one => one.dataset.order === order);

  // Where the top edge of the window goes through one of these, somebody reads it.
  const read = one => { const { top, bottom } = one.getBoundingClientRect(); return top < 0 && bottom > 0; };

  // Shows or hides these at once, or by their height where they are in view. `room`: what stands around them and
  // keeps less space below while they are gone.
  function slide(parts, hidden, apply, room = []) {
    const moves = still() ? [] : parts.filter(one => one.animate && one.isConnected);
    const from = moves.map(one => (hidden ? one.getBoundingClientRect().height : 0));
    if (!hidden) apply();
    if (!moves.length) { if (hidden) apply(); return; }
    const runs = moves.map((one, index) => {
      const style = getComputedStyle(one), full = { height: `${hidden ? from[index] : one.getBoundingClientRect().height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1, overflow: "clip" };
      const none = { height: "0px", marginTop: "0px", marginBottom: "0px", opacity: 0, overflow: "clip" };
      return one.animate(hidden ? [full, none] : [none, full], { ...timed("layer", "out"), fill: hidden ? "forwards" : "none" });
    });
    for (const [one, less] of room) {
      const keyframes = [{ marginBottom: getComputedStyle(one).marginBottom }, { marginBottom: less }];
      runs.push(one.animate(hidden ? keyframes : keyframes.reverse(), { ...timed("layer", "out"), fill: hidden ? "forwards" : "none" }));
    }
    if (hidden) Promise.allSettled(runs.map(run => run.finished)).then(() => { apply(); for (const run of runs) run.cancel(); });
  }

  // Folds or unfolds the rows and the answers on the way.
  function arrange(host, tasks, { asked = false, first = false } = {}) {
    const open = stands(host.turn, tasks), folds = tasks.every(task => task.how === "done"), folded = folds && !opened.has(host.turn.id);
    const between = folds ? answers(host, tasks) : [], marked = partsOf(host.turn.id);
    const gone = folded ? between.filter(one => !one.hasAttribute("data-order-folded")) : [];
    const back = marked.filter(one => one.hasAttribute("data-order-folded") && (!folded || !between.includes(one)));
    // The last answer comes right after the line, as a row would, where nothing else was said in between.
    const turn = host.node.closest(".thread-history-turn"), line = between.find(one => one.matches(".thread-watch-run"));
    let next = turn?.nextElementSibling;
    while (next && between.includes(next)) next = next.nextElementSibling;
    const close = Boolean(folded && line && (next || document.getElementById("threadAsk")).contains(line));
    if (host.open === open && host.folded === folded && !gone.length && !back.length) { turn?.toggleAttribute("data-order-close", close); return; }
    // Keep a pending check with its hint while the completed tasks fold (tasks.css).
    const pills = host.folded !== folded ? [...host.node.parentElement?.children || []].filter(one => one.classList.contains("agent-watch-pill-row") && !one.querySelector(".plan-check > *")) : [];
    const rows = host.open !== open ? [host.rows] : [], over = [...pills, ...gone];
    if (!first && !asked && over.some(read)) { waits = true; return; }
    Object.assign(host, { open, folded });
    host.count.setAttribute("aria-expanded", String(open));
    for (const one of between) one.dataset.order = host.turn.id;
    const goes = [...(open ? [] : rows), ...(folded ? pills : []), ...gone], comes = [...(open ? rows : []), ...(folded ? [] : pills), ...back];
    const apply = (list, hide) => () => {
      // Somebody can have thought otherwise while it moved.
      if (host.open !== open || host.folded !== folded) return;
      host.node.toggleAttribute("data-folded", folded);
      for (const one of list) {
        if (one === host.rows) one.hidden = hide;
        else if (!pills.includes(one)) one.toggleAttribute("data-order-folded", hide);
        if (one.matches(".thread-watch-run")) one.parentElement?.toggleAttribute("data-order-close", hide);
      }
      turn?.toggleAttribute("data-order-close", close);
      // A question in one of the rows goes over the field with them, and comes back.
      App.orderAsks?.look();
    };
    const parts = [...goes, ...comes], above = !asked && parts.length > 0 && parts.every(one => one.getBoundingClientRect().bottom <= 0);
    if (first || above || !parts.length) {
      const last = parts.at(-1), keep = above ? App.chatScroll?.preserveAbove?.(last, last.nextElementSibling) : null;
      apply(goes, true)();
      apply(comes, false)();
      keep?.();
      return;
    }
    const room = list => [...(turn && close !== turn.hasAttribute("data-order-close") ? [[turn, "var(--space-2)"]] : []), ...list.filter(one => one.matches(".thread-watch-run")).map(one => [one.parentElement, "0px"])];
    if (goes.length) slide(goes, true, apply(goes, true), room(goes));
    if (comes.length) slide(comes, false, apply(comes, false), room(comes));
  }

  const end = body => [body._simulator, body._browser, body._projects, body._documents, body._pages, body._pictures].find(one => one?.parentNode === body.parentNode) || body;

  function draw(host, { asked = false } = {}) {
    const { node: box, body, turn } = host, tasks = served(turn.plan_chat, turn.id, turn.tasks);
    // Its last words still come into view, and would push it down.
    const there = box.isConnected;
    if (!there && (!tasks.length || App.streamReveal?.pending?.(body))) return;
    const stood = there && host.open ? box.getBoundingClientRect().height : 0;
    // Above what is being read, the page moves with it. In view, it opens: what stands below glides.
    const keep = there ? App.chatScroll?.preserveAbove?.(box, box.nextElementSibling) : null;
    App.taskRows.tally(host.count, tasks);
    // Pictures are only loaded for somebody who looks at them.
    host.drawn ||= stands(turn, tasks);
    if (host.drawn) host.list.draw({ open: tasks });
    if (!there) {
      end(body).after(box);
      if (written.has(body) && !still()) box.animate?.([{ opacity: 0 }, { opacity: 1 }], timed("layer", "out"));
    }
    if (keep) keep();
    else if (!still() && stood) {
      const height = box.getBoundingClientRect().height;
      if (Math.abs(height - stood) >= 1) box.animate?.([{ height: `${stood}px`, overflow: "clip" }, { height: `${height}px`, overflow: "clip" }], timed("layer", "out"));
    }
    arrange(host, tasks, { asked, first: !there });
  }

  function under(body, turn) {
    if (body.id === "agentAnswerBody") {
      latest = { body, chat: turn?.status === "pending" ? "" : turn?.plan_chat || "" };
      schedule();
    }
    if (!turn?.plan_chat || turn.status === "pending") {
      written.add(body);
      if (body._order) { hosts.delete(body._order); body._order.node.remove(); delete body._order; }
      return;
    }
    if (body._order?.turn.id !== turn.id) {
      if (body._order) { hosts.delete(body._order); body._order.node.remove(); }
      body._order = make(turn);
    }
    Object.assign(body._order, { body, turn });
    draw(body._order);
    // The answers after it can come onto the page later than it does.
    schedule();
  }

  // "“X” is done", from the chat it was done in (agent-activity.js letterLine).
  function letters() {
    for (const fold of document.querySelectorAll(".chat-letter")) {
      const { id, title, state } = fold._chat || {};
      fold._changes = App.taskRows.changes(fold._changes, id, title, state === "done" && App.taskRows.left(id));
      if (fold._changes && fold.nextSibling !== fold._changes) fold.after(fold._changes);
    }
  }

  function own() {
    const { body, chat } = latest || {};
    if (!body) return;
    const { title, query } = (window.bookmarksData || []).find(item => item?.id === chat) || {};
    body._changes = App.taskRows.changes(body._changes, chat, title || query, Boolean(chat) && body._changesOf?.plan_chat === chat && App.taskRows.left(chat));
    if (body._changes && !body._changes.isConnected) end(body).after(body._changes);
  }

  function redraw() {
    frame = 0;
    waits = false;
    letters();
    own();
    for (const host of hosts) {
      if (host.body.isConnected) draw(host);
      else hosts.delete(host);
    }
  }
  // What a task is doing is not said here.
  const schedule = change => { if (!change?.steps) frame ||= requestAnimationFrame(redraw); };
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());
  window.addEventListener("scroll", () => { if (waits) schedule(); }, { passive: true });
  window.addEventListener("consensio:chat-forgotten", event => { forgotten.add(event.detail?.id); for (const tasks of met.values()) tasks.delete(event.detail?.id); schedule(); });
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) { met.clear(); opened.clear(); closed.clear(); forgotten.clear(); } });

  function reveal(node) {
    const { order } = node?.dataset || {}, host = node?.hasAttribute("data-order-folded") && [...hosts].find(one => one.turn.id === order);
    if (!host) return;
    opened.add(order);
    draw(host, { asked: true });
    // Whoever looks for it measures where it is at once.
    for (const one of partsOf(order)) for (const run of one.getAnimations?.() || []) run.finish();
  }

  App.orderTasks = Object.freeze({ under, served, reveal, arrange: () => schedule() });
})();
