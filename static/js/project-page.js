// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js): one line for each open chat, what
// waits for the person first, and what is over folded into one line. What the
// project chat handed out stands under the order it came of, which says how
// much of it is done; what the person began stands apart from it.
//
// Behind it lies the project chat, which hands out tasks (docs/connect.md
// "Koordinierender Chat"), or the new chat that becomes it: the field at the
// foot is that chat's own composer (tasks.css), so its model, its draft and
// its Stop are the ones of the chat. Sending shows the chat (query-send.js).
// Rows from task-rows.js; watch.js puts the page in the chat's place. Loaded
// with the page Tasks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Of what is over: more than anybody reads at once.
  const SHOWN = 30;
  // Of the person's own chats that are over, so many stand below an order without a click: what they began is told
  // apart from what was handed out, and there is mostly nothing of it at work.
  const NEAR = 3;
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const isOpen = () => node("projectPage")?.hidden === false;
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }

  let id = "";
  let unfolded = null;             // null until the person or the end of all work said so
  const stood = new Set();         // orders that were on the page since it opened: one that gets done stays
  const heads = new Map();         // order -> its line above its tasks
  let found = null;
  let list = null;
  let over = null;
  let tried = "";                  // for what a chat was laid behind the page last, so that one that does not come is asked for once
  let laying = false;
  // {id, chat, lead, before, intent}: what stands behind it because the page put it there; `before` is the chat the
  // person left for the page. Any choice of theirs ends that (run-registry.js intent).
  let laid = null;
  let seed = "";                   // the words in the field when it became this project's
  let frame = 0;
  let asked = "";
  let beside = "";                 // for what the list of all chats was set last
  let stepped = null;

  function idOfPath() {
    try { return decodeURIComponent(window.location.hash.slice(1)); } catch (_) { return ""; }
  }

  // A computer that knows of project chats stops those first, and with them what they have begun, so that nothing new
  // begins while the others end (docs/connect.md "Koordinierender Chat"). It is told all of them: one that is quiet
  // can have a message on its way.
  function stopAll() {
    const ids = projects.chatsOf(id).map(chat => chat.id), at = new Map();
    for (const chat of ids) {
      const own = App.connect.chat(chat);
      if (own && App.connect.devices().find(device => device.id === own.device)?.coordinates) at.set(own.device, [...(at.get(own.device) || []), own.chat]);
    }
    for (const [device, chats] of at) {
      App.connect.request("POST", `/connect/d/${encodeURIComponent(device)}/chats/stop`, { chats: chats.slice(0, MOST_STOPPED) })
        .catch(() => App.showPopup?.("Your computer couldn’t do that. Try again."));
    }
    // An answer that this page follows ends on it at once.
    for (const task of ids.map(App.connectTasks.get).filter(Boolean)) {
      if (task.run || (!at.has(task.device) && AT_WORK.includes(task.state))) App.connectTasks.stop(task.id);
      else if (!at.has(task.device) && task.state === "later") App.planLater?.drop(task.id);
    }
  }

  const AT_WORK = ["running", "queued", "asking"];
  // `later`: it goes on by itself once its plan is free again.
  const goesOn = state => AT_WORK.includes(state) || state === "later";

  const needs = task => ["asking", "failed"].includes(task.state);
  const isOver = task => ["done", "rest"].includes(task.state);
  // One that did not get done says so.
  const day = task => (["failed", "stopped"].includes(task.how) ? App.taskRows.word(task) : App.inbox?.when(task.ended) || "");
  function inTurn(tasks) {
    const { you, running, queued } = App.taskRows.sorted(tasks);
    return [...you.sort((one, other) => (one.state === "failed") - (other.state === "failed")), ...running, ...queued];
  }

  // `orders`: what the project chat has to do, each with its tasks. `own`: the open chats that the person began.
  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id));
    const main = projects.leadOf(id);
    const all = new Map((main?.orders || []).map(order => [order.id, { ...order, tasks: [] }]));
    const own = [];
    for (const chat of chats) {
      if (chat.id === main?.id) continue;
      const { task } = chat, title = chat.title || chat.query || "", ended = App.chatList.toTime(chat.timestamp) || 0;
      const now = task ? App.taskRows.given({ id: chat.id, title, task }) : App.connectTasks.get(chat.id);
      const order = task && task.by === main?.id && all.get(task.serves.findLast(one => all.has(one)));
      (order ? order.tasks : own).push(!now || isOver(now) ? { id: chat.id, state: "rest", how: now?.how, code: now?.code, title, plan: "", ended, own: !order, begun: task?.begun } : now);
    }
    const open = [...own, ...[...all.values()].flatMap(order => order.tasks)].filter(task => !isOver(task)), state = main && App.connectTasks.get(main.id)?.state || "";
    // Before the computers have said what they work on, all of it seems to be over.
    const heard = known() && App.connectTasks.heard();
    const given = [...all.values()].filter(order => order.tasks.length).reverse();
    const orders = given.filter((order, index) => stood.has(order.id) || order.tasks.some(task => !isOver(task)) || (heard && !open.length && !index));
    if (heard) {
      for (const order of orders) stood.add(order.id);
      // Its project chat may be about to hand out more.
      if (!open.length && !goesOn(state)) unfolded ??= true;
    }
    orders.sort((one, other) => other.tasks.some(needs) - one.tasks.some(needs));
    const latest = (one, other) => other.ended - one.ended, ended = own.filter(isOver).sort(latest), near = orders.length ? NEAR : 0;
    return { main, any: chats.length > 0, state, open, own: [...inTurn(own), ...ended.slice(0, near)], newest: given[0]?.id, asking: given.some(order => order.id === main?.order) ? main.order : given[0]?.id,
      orders: orders.map(order => ({ ...order, tasks: [...inTurn(order.tasks), ...order.tasks.filter(isOver).sort((one, other) => (one.begun < other.begun ? -1 : 1))] })),
      over: [...ended.slice(near), ...given.filter(order => !orders.includes(order)).flatMap(order => order.tasks)].sort(latest) };
  }

  // What was asked for, how far it is, and the way to where it was asked.
  function headOf(order) {
    let head = heads.get(order.id);
    if (!head) {
      const node = document.createElement("h2"), open = Object.assign(document.createElement("button"), { type: "button", className: "project-order-open" });
      node.className = "project-order";
      const [words, sign, state] = ["project-order-words", "tasks-sign", "project-order-state"].map(className => Object.assign(document.createElement("span"), { className }));
      for (const part of [words, state]) part.dataset.i18nSkip = "";
      words.translate = false;
      sign.setAttribute("aria-hidden", "true");
      open.append(words, sign, state);
      open.addEventListener("click", () => openOrder(order.id));
      node.append(open);
      heads.set(order.id, head = { node, words, state });
    }
    // The project chat itself waits, with what it works on now.
    const asks = order.id === found.asking && needs({ state: found.state });
    head.node.toggleAttribute("data-asks", asks);
    // The message a chat began with is what the chat is called after.
    App.taskRows.swap(head.words, (order.first && found.main.title) || order.text || App.t("Project chat"));
    App.taskRows.swap(head.state, asks ? App.taskRows.word({ state: found.state }) : App.taskRows.progress(order.tasks));
    return head.node;
  }

  // An order that comes while the page is open brings its tasks one after the other; what was there on opening stands.
  function draw() {
    const { orders, own } = found, first = orders.length ? own.filter(needs) : [], rest = own.filter(task => !first.includes(task));
    const groups = [["you", ""], ...orders.map(order => [order.id, headOf(order)]), orders.length ? ["own", App.t("Your own chats")] : ["open", ""]];
    list.draw({ you: first, own: rest, open: rest, ...Object.fromEntries(orders.map(order => [order.id, order.tasks])) }, groups);
  }

  const registry = () => App.runRegistry;
  const shown = () => registry().visible()?.bookmark?.id || registry().getSelectedConversationIdentity()?.bookmarkId || "";
  const still = () => Boolean(laid) && laid.intent === registry().intent();
  const lead = () => projects.canLead(id)?.id || "";
  const words = () => node("questionInput")?.value || "";
  const writing = () => Boolean(words().trim()) && words() !== seed;

  // Whether the field is that of this project. What was asked for can still load, or not come at all: the field would
  // then be that of the chat that was open before, and so would be the message. Nothing is changed under words that
  // somebody is writing here.
  function ours(main) {
    if (registry().opening() || registry().awaited()) return false;
    if (main && shown() === main.id) return true;
    const fresh = still() && laid.id === id && !laid.chat && !registry().visible() && !shown();
    return fresh && ((!main && laid.lead === lead()) || (document.body.classList.contains("is-project-laid") && writing()));
  }

  // Whether the computers have said what they are, or there is none to ask.
  const answered = () => !App.connect?.allowed?.().length || !["idle", "loading"].includes(App.connect.status());

  // Puts the project chat behind the page, or the new chat that becomes it. Nobody chose it: it changes no setting, any
  // choice comes first, and a temporary chat, which would be over with it, stays.
  function lay(main) {
    if (laying || ours(main) || registry().opening() || registry().awaited() || !answered()) return;
    if (App.temporaryChat?.current?.() || (App.temporaryChat?.armed?.() && words().trim())) return;
    // Its older chats may hold a project chat.
    if (!main && !projects.about(id).folder && !projects.hasChats(id)) return;
    const device = main ? App.connect.chat(main.id)?.device : "";
    const wanted = [id, main?.id || "", main ? App.connect.devices().some(one => one.id === device && one.online) : lead()].join(" ");
    if (tried === wanted) return;
    tried = wanted;
    const before = still() ? laid.before : shown();
    const focused = document.activeElement, field = node("questionInput");
    laying = true;
    try {
      if (main) {
        laid = { id, chat: main.id, lead: "", before, intent: registry().intent() };
        // Undefined: something else came first, so it is asked for again.
        Promise.resolve(window.openBookmark?.(main.id, { quiet: true, unasked: true }))
          .then(there => { if (there === undefined && tried === wanted) tried = ""; }, () => {}).then(() => schedule());
      } else {
        projects.startLead(id);
        laid = { id, chat: "", lead: lead(), before, intent: registry().intent() };
      }
    } finally { laying = false; }
    // A new chat takes the focus: a finger did not ask for the keyboard, and whoever stands elsewhere stays there.
    if (document.activeElement === field && focused !== field && (focused !== document.body || window.matchMedia("(pointer: coarse)").matches)) {
      field.blur();
      if (focused !== document.body) focused?.focus?.({ preventScroll: true });
    }
  }

  function render(steps = null) {
    frame = 0;
    stepped = new Set();
    if (!isOpen()) return;
    const now = idOfPath();
    if (now !== id) { id = now; unfolded = null; stood.clear(); heads.clear(); }
    const project = projects.about(id);
    const missing = !project && known();
    node("projectPageEmpty").hidden = !missing;
    node("projectPageInner").hidden = !project;
    if (missing) say(node("projectPageEmpty"), away() ? App.t("This project appears once {computer} is reachable.", { computer: away().name }) : App.t("This project isn’t here anymore."));
    if (!project) { leave(); return; }
    // An older chat of the project may stand in no page of the list yet.
    if (asked !== id) { asked = id; Promise.resolve(projects.bring(id)).then(() => schedule()); }
    // What the project chat gave to others has its signs in a column, a chat of the person's own its day.
    list ||= App.taskRows.list(node("projectPageBody"), [], { state: task => (task.own && isOver(task) ? day(task) : App.taskRows.word(task)), signed: key => !["you", "own", "open"].includes(key) });
    over ||= App.taskRows.list(node("projectPageOver"), [["over", ""]], { state: day });
    if (steps) return;
    found = lists();
    say(node("projectPageTitle"), project.name);
    draw();
    const done = node("projectPageDone");
    done.hidden = !found.over.length;
    say(done.firstElementChild, App.t(found.over.length === 1 ? "1 done" : "{count} done", { count: found.over.length }));
    done.setAttribute("aria-expanded", String(unfolded === true));
    node("projectPageOver").hidden = !unfolded;
    over.draw({ over: unfolded ? found.over.slice(0, SHOWN) : [] });
    const chat = node("projectPageChat");
    chat.hidden = !found.main;
    // It is no row of the list, so what it waits for shows at the way to it.
    chat.toggleAttribute("data-asks", needs(found));
    // Not before its older chats came: they may be all there is.
    const empty = !found.any && !found.main && (Boolean(project.folder) || projects.hasChats(id));
    document.body.classList.toggle("is-project-folder", Boolean(project.folder));
    if (beside !== `${id} ${empty}`) {
      beside = `${id} ${empty}`;
      // The list beside it shows all chats, or the same names would stand there twice. An empty project has its
      // options in its row there.
      projects.look(empty ? id : null);
    }
    lay(found.main);
    field(found.main, empty);
  }

  function field(main, empty) {
    const there = ours(main);
    if (there && !document.body.classList.contains("is-project-laid")) seed = words();
    // It came, so it may be asked for again when something takes it away.
    if (there) tried = "";
    document.body.classList.toggle("is-project-laid", there);
    document.body.classList.toggle("is-project-empty", there && empty);
  }

  // From here into one of its chats: the list looks into the project, whose row leads back.
  const into = () => projects.look(id);
  // The chat behind the page takes its place. False where that is not the project's: no message goes there.
  // `sent`: with the message that goes there.
  function show(sent = false) {
    if (!ours(found?.main)) return false;
    // Which folder it is about is still to be said: the words wait in the field.
    if (App.connectAccess?.next?.()?.asks) { App.connectAccess.open(); return false; }
    laid = null;
    if (sent) carry();
    into();
    App.watch?.leave?.();
    return true;
  }
  // The words go up from the field to where they stand in the chat, as the field goes to its place there (app-core.js
  // glideComposer).
  const COMES_WITHIN_MS = 1500;
  function carry() {
    const said = words().trim().slice(0, 40), from = node("questionInput")?.getBoundingClientRect().top, until = performance.now() + COMES_WITHIN_MS;
    // The start screen lies between this page and a new chat: only the empty project's looks like it.
    document.body.classList.toggle("is-project-sending", !document.body.classList.contains("is-project-empty"));
    const over = () => document.body.classList.remove("is-project-sending");
    const look = () => {
      const bubble = document.querySelector("#threadAsk:not([hidden]) > .thread-ask-bubble");
      if (!said || !bubble?.textContent.includes(said)) { if (performance.now() < until) requestAnimationFrame(look); else over(); return; }
      const by = from - bubble.getBoundingClientRect().top, timing = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
      if (by > 0 && bubble.animate && !App.motion?.reduced?.()) bubble.animate([{ translate: `0 ${by}px`, opacity: 0 }, { opacity: 1, offset: .3 }, { translate: "0 0", opacity: 1 }], timing);
      setTimeout(over, timing.duration);
    };
    requestAnimationFrame(look);
  }
  function openMain() {
    if (!found?.main || (shown() === found.main.id && show())) return;
    into();
    window.openBookmark?.(found.main.id);
  }
  // The chat opens at its end, where the newest order stands. An earlier one is further up.
  function openOrder(order) {
    if (order === found.newest) { openMain(); return; }
    const chat = found.main.id, bar = document.querySelector(".app-mobile-header")?.offsetHeight || 0;
    const place = () => {
      const turn = document.querySelector(`.thread-history-turn[data-turn-id="${CSS.escape(order)}"]`);
      return turn ? Math.max(0, turn.getBoundingClientRect().top + window.scrollY - bar - 24) : null;
    };
    App.chatScroll?.returnTo?.(place, chat);
    if (shown() !== chat || !show()) { into(); window.openBookmark?.(chat, { turnId: order }); return; }
    const chosen = registry().intent();
    Promise.resolve(App.followup?.reach?.(order)).catch(() => {}).then(() => {
      if (chosen !== registry().intent()) return;
      App.chatScroll?.returnTo?.(place, chat);
      App.chatScroll?.opened?.();
    });
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function leave() {
    asked = tried = beside = "";
    list?.draw({}, []);
    heads.clear();
    over?.draw({ over: [] });
    document.body.classList.remove("is-project-laid", "is-project-empty", "is-project-folder");
  }

  // The computer a folder lies on, while it cannot say anything of it.
  const away = () => (id.includes("/") && App.connect?.devices?.().find(device => device.id === id.split("/")[0] && !device.online)) || null;

  // Whether what is not there by now is gone or away: the account and its computers have answered.
  const known = () => window.__consensioAuthState?.known === true && (!window.__consensioAuthState.uid
    || (projects.heard() && (!id.includes("/") || !App.connect?.allowed?.().length || (App.connect.status() === "ready" && (Boolean(away()) || App.connectTasks.connected())))));

  function schedule(change = {}) {
    if (change.steps) change.steps.forEach(one => stepped?.add(one));
    else stepped = null;
    if (!frame && isOpen()) frame = requestAnimationFrame(() => render(stepped));
  }

  node("projectPageChat")?.addEventListener("click", openMain);
  node("projectPageInner")?.addEventListener("click", event => { if (event.target.closest(".tasks-open")) into(); });
  node("projectPageDone")?.addEventListener("click", () => { unfolded = !unfolded; render(); });
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    projects.menu(event.currentTarget, id, { keyboard: event.detail === 0,
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.open.some(task => goesOn(task.state)) || goesOn(found?.state) ? stopAll : null });
  });
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) laid = null; schedule(); });
  window.addEventListener("consensio:view-changed", event => {
    if (event.detail?.page === "project") return;
    tried = beside = "";
    unfolded = null;
    stood.clear();
    document.body.classList.remove("is-project-laid");
    // The new chat was only for the page.
    if (still() && !laid.chat) projects.disarm();
    // A step back in the browser still asks for the chat before (chat-address.js), and so does the way that closed it.
    if (!window.history.state?.watchPage) setTimeout(() => { if (!isOpen()) laid = null; });
  });
  const VIEWS = ["opening", "opening-failed", "visible", "visible-cleared", "saved-view", "conversation-selected", "cleared"];
  window.addEventListener("consensio:run-registry-change", event => { if (VIEWS.includes(event.detail?.type)) schedule(); });
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render(), show: () => show(true), laying: () => laying,
    // The chat the person left for the page ("" for a new one), while another one stands there only for the page;
    // else null (chat-address.js).
    before: () => (still() ? laid.before : null) });
  render();
})();
