// App.orderTasks: under an answer of a project chat (docs/connect.md
// "Koordinierender Chat") the tasks that came of the message it answers, a
// row for each as on the page of the project, with the pictures it has shown,
// and how many are done. What a later answer began for the same order stands
// here, too: the computer names the orders a task serves. Rows from
// task-rows.js; called by connect-access.js. Loaded with the pages Tasks and
// Project.
//
// Once all of several are done they fold into one line, and with them what the
// project chat said on the way: of the answers to their results only the last
// one stays, without the line of the result it answers. The line shows all of
// it again.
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
  const met = new Map();           // order -> its tasks as they were heard of last: one that was put away stays
  const forgotten = new Set();     // tasks whose chat was deleted
  let frame = 0;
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
  const MARK = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.5L9.5 7 5 11.5"/></svg>';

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

  let serial = 0;
  function make(turn) {
    const box = node("div", "order-tasks"), state = node("p", "order-state"), rows = node("div", "order-rows");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", App.t("Tasks"));
    const fold = Object.assign(node("button", "order-fold"), { type: "button", hidden: true });
    const words = node("span", "order-fold-words");
    fold.append(words);
    fold.insertAdjacentHTML("beforeend", MARK);
    rows.id = `order-rows-${++serial}`;
    fold.setAttribute("aria-controls", rows.id);
    for (const one of [state, words]) one.dataset.i18nSkip = "";
    box.append(state, fold, rows);
    const host = { node: box, state, fold, words, rows, body: null, turn, folds: false, folded: null, list: App.taskRows.list(rows, [["open", ""]], { state: App.taskRows.word, signed: () => true, below: pictures }) };
    fold.addEventListener("click", () => {
      if (opened.has(turn.id)) opened.delete(turn.id); else opened.add(turn.id);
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
    const folds = tasks.length > 1 && tasks.every(task => task.how === "done");
    const folded = folds && !opened.has(host.turn.id);
    const between = folds ? answers(host, tasks) : [], marked = partsOf(host.turn.id);
    const gone = folded ? between.filter(one => !one.hasAttribute("data-order-folded")) : [];
    const back = marked.filter(one => one.hasAttribute("data-order-folded") && (!folded || !between.includes(one)));
    const rows = host.folded !== folded;
    if (folds !== host.folds) {
      host.folds = folds;
      host.fold.hidden = !folds;
      host.state.hidden = folds || !host.state.textContent;
      if (folds && !first && !still()) host.fold.animate?.([{ opacity: 0 }, { opacity: 1 }], timed("state", "standard"));
    }
    const words = App.t("{count} tasks done", { count: tasks.length });
    if (folds && host.words.textContent !== words) host.words.textContent = words;
    // The last answer comes right after the line, as a row would, where nothing else was said in between.
    const turn = host.node.closest(".thread-history-turn"), line = between.find(one => one.matches(".thread-watch-run"));
    let next = turn?.nextElementSibling;
    while (next && between.includes(next)) next = next.nextElementSibling;
    const close = Boolean(folded && line && (next || document.getElementById("threadAsk")).contains(line));
    if (!rows && !gone.length && !back.length) { if (host.folded === folded) turn?.toggleAttribute("data-order-close", close); return; }
    // With its tasks out of the way the answer that gave them is over, and so is what can be done with it (tasks.css).
    const its = rows ? [host.rows, ...[...host.node.parentElement?.children || []].filter(one => one.matches(".agent-watch-pill-row"))] : [];
    const parts = [...its, ...gone, ...back];
    if (!first && !asked && [...(rows ? [host.node] : []), ...gone].some(read)) { waits = true; host.fold.setAttribute("aria-expanded", "true"); return; }
    host.folded = folded;
    host.fold.setAttribute("aria-expanded", String(!folded));
    for (const one of between) one.dataset.order = host.turn.id;
    const apply = (list, hide) => () => {
      // Somebody can have thought otherwise while it moved.
      if (host.folded !== folded) return;
      for (const one of list) {
        if (one === host.rows) { one.hidden = hide; host.node.toggleAttribute("data-folded", hide); }
        else if (!its.includes(one)) one.toggleAttribute("data-order-folded", hide);
        if (one.matches(".thread-watch-run")) one.parentElement.toggleAttribute("data-order-close", hide);
      }
      turn?.toggleAttribute("data-order-close", close);
    };
    const at = parts.map(one => one.getBoundingClientRect()), above = !asked && at.every(({ bottom }) => bottom <= 0);
    if (first || above) {
      const last = parts.at(-1), keep = first ? null : App.chatScroll?.preserveAbove?.(last, last.nextElementSibling);
      apply([...(folded ? its : []), ...gone], true)();
      apply([...(folded ? [] : its), ...back], false)();
      keep?.();
      return;
    }
    const goes = [...(folded ? its : []), ...gone], comes = [...(folded ? [] : its), ...back];
    const room = parts => [...(turn && close !== turn.hasAttribute("data-order-close") ? [[turn, "var(--space-2)"]] : []), ...parts.filter(one => one.matches(".thread-watch-run")).map(one => [one.parentElement, "0px"])];
    if (goes.length) slide(goes, true, apply(goes, true), room(goes));
    if (comes.length) slide(comes, false, apply(comes, false), room(comes));
  }

  function draw(host, { asked = false } = {}) {
    const { node: box, state, body, turn } = host, tasks = served(turn.plan_chat, turn.id, turn.tasks);
    // Its last words still come into view, and would push it down.
    const stands = box.isConnected;
    if (!stands && (!tasks.length || App.streamReveal?.pending?.(body))) return;
    const stood = stands && !host.folded ? box.getBoundingClientRect().height : 0;
    // Above what is being read, the page moves with it. In view, it opens: what stands below glides.
    const keep = stands ? App.chatScroll?.preserveAbove?.(box, box.nextElementSibling) : null;
    const words = App.taskRows.progress(tasks), folds = tasks.length > 1 && tasks.every(task => task.how === "done");
    if (stands && !folds) App.taskRows.swap(state, words); else if (state.textContent !== words) state.textContent = words;
    if (!host.folds) state.hidden = !words;
    host.list.draw({ open: tasks }, undefined, { enter: written.has(body) });
    if (!stands) {
      const above = [body._simulator, body._browser, body._projects, body._documents, body._pages, body._pictures].find(one => one?.parentNode === body.parentNode) || body;
      above.after(box);
    }
    if (keep) keep();
    else if (!still() && stands && !host.folded) {
      const height = box.getBoundingClientRect().height;
      if (Math.abs(height - stood) >= 1) box.animate?.([{ height: `${stood}px`, overflow: "clip" }, { height: `${height}px`, overflow: "clip" }], timed("layer", "out"));
    }
    arrange(host, tasks, { asked, first: !stands });
  }

  function under(body, turn) {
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

  function redraw() {
    frame = 0;
    waits = false;
    for (const host of hosts) {
      if (host.body.isConnected) draw(host);
      else hosts.delete(host);
    }
  }
  // What a task is doing is not said here.
  const schedule = change => { if (!change?.steps && hosts.size) frame ||= requestAnimationFrame(redraw); };
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());
  window.addEventListener("scroll", () => { if (waits) schedule(); }, { passive: true });
  window.addEventListener("consensio:chat-forgotten", event => { forgotten.add(event.detail?.id); for (const tasks of met.values()) tasks.delete(event.detail?.id); schedule(); });
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) { met.clear(); opened.clear(); forgotten.clear(); } });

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
