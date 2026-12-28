// App.orderTasks: under an answer of a project chat (docs/connect.md
// "Koordinierender Chat") the tasks that came of the message it answers, a
// row for each as on the page of the project, and how many are done. What a
// later answer began for the same order stands here, too: the computer names
// the orders a task serves. Rows from task-rows.js; called by
// connect-access.js. Loaded with the pages Tasks and Project.
//
//   under(body, turn)      `turn`: the saved answer, null while it is written
//   served(chat, order)    the tasks of one order as this page knows them, in
//                          the order they were begun
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const hosts = new Set();
  let frame = 0;

  // The list of chats says it newest, but may not reach that far back: `known` came with the answer.
  function served(chat, order, known = []) {
    const found = new Map(known.map(one => [one.id, one]));
    for (const item of window.bookmarksData || []) {
      if (item?.task?.by === chat && item.task.serves.includes(order)) found.set(item.id, { id: item.id, title: item.title || item.query || "", task: item.task });
    }
    return [...found.values()].sort((one, other) => (one.task.begun < other.task.begun ? -1 : 1)).map(App.taskRows.given);
  }

  function make() {
    const node = Object.assign(document.createElement("div"), { className: "order-tasks" });
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", App.t("Tasks"));
    const state = document.createElement("p"), rows = document.createElement("div");
    state.className = "order-state";
    state.dataset.i18nSkip = "";
    node.append(state, rows);
    const host = { node, state, body: null, turn: null, list: App.taskRows.list(rows, [["open", ""]], { state: App.taskRows.word }) };
    hosts.add(host);
    return host;
  }

  function draw(host) {
    const { node, state, body, turn } = host, tasks = served(turn.plan_chat, turn.id, turn.tasks);
    // Its last words still come into view, and would push it down.
    const stands = node.isConnected;
    if (!stands && (!tasks.length || App.streamReveal?.pending?.(body))) return;
    const stood = node.getBoundingClientRect().height;
    // Above what is being read, the page moves with it. In view, it opens: what stands below glides.
    const keep = stands ? App.chatScroll?.preserveAbove?.(node, node.nextElementSibling) : null;
    const words = App.taskRows.progress(tasks);
    if (state.textContent !== words) state.textContent = words;
    state.hidden = !words;
    host.list.draw({ open: tasks });
    if (!stands) {
      const above = [body._simulator, body._browser, body._projects, body._documents, body._pages, body._pictures].find(one => one?.parentNode === body.parentNode) || body;
      above.after(node);
    }
    if (keep) { keep(); return; }
    if (App.motion?.reduced?.() || document.hidden) return;
    const height = node.getBoundingClientRect().height;
    if (!stands) node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: App.motion?.ms?.("layer") ?? 320, easing: "ease-out" });
    else if (Math.abs(height - stood) >= 1) node.animate?.([{ height: `${stood}px`, overflow: "clip" }, { height: `${height}px`, overflow: "clip" }], { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" });
  }

  function under(body, turn) {
    if (!turn?.plan_chat || turn.status === "pending") {
      if (body._order) { hosts.delete(body._order); body._order.node.remove(); delete body._order; }
      return;
    }
    if (body._order?.turn.id !== turn.id) {
      under(body, null);
      body._order = make();
    }
    Object.assign(body._order, { body, turn });
    draw(body._order);
  }

  function redraw() {
    frame = 0;
    for (const host of hosts) {
      if (host.body.isConnected) draw(host);
      else hosts.delete(host);
    }
  }
  // What a task is doing is not said here.
  const schedule = change => { if (!change?.steps && hosts.size) frame ||= requestAnimationFrame(redraw); };
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.orderTasks = Object.freeze({ under, served });
})();
