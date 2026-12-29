// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js), and without an id the one on which a
// project begins. From the top: what waits for the person, answered right
// there; tasks by status, including results already read; and the updates, the
// newest first: what came of each chat, and what a task posted while it worked,
// words or pictures (connect/chats_tool.mjs post_update). What an update holds
// is up to the chats and to what the person asked them for; the page only says
// from where it comes. What runs at set times is no part of it: it has the page
// Scheduled.
//
// Behind it lies the project chat, which hands out tasks (docs/connect.md
// "Koordinierender Chat"), or the new chat that begins in the project: the
// field at the foot is that chat's own composer (tasks.css), so its model, its
// draft and its Stop are the ones of the chat. Sending shows the chat
// (query-send.js), and Back leads from there to this page.
// Loaded with the page Tasks; watch.js puts it in the chat's place.
//
// Exports: window.App.projectPage
//   render()       draws the project of the address
//   show()         the message of the field goes out: its chat takes the
//                  page's place. False where that is not the project's
//   leaves(id)     that project goes: all projects stand there instead.
//                  Returns the way back for its Undo, null where another page is
//   gone()         the page is out of sight, also the last of its way out
//   behind(id)     draws this project while a chat of it is still open: the
//                  finger brings the page over it (projects-page.js)
//   laying(), before()  for whoever hears that a chat was opened behind it
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // More than anybody reads at once.
  const SHOWN = 12;
  const TASK_PREVIEW = 3;
  const GROUPS = { working: "projectPageWork", waiting: "projectPageWait", finished: "projectPageDone", others: "projectPageOther" };
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  // The questions on the page are followed that much longer once it is left, so that the way back finds them drawn.
  const READ_ON_MS = 60000;
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  const isOpen = () => node("projectPage")?.hidden === false;
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }
  // The person's or a model's own words.
  function given(at) {
    at.dataset.i18nSkip = "";
    at.translate = false;
    return at;
  }

  let id = null;                   // null until the page was open
  let more = false;                // all of what came before
  let chosen = null;               // null follows live work, "" keeps the list folded
  let expanded = "";
  let found = null;
  let drawn = "";                  // the project whose content stands on the page
  let tried = "";                  // for what a chat was laid behind the page last, so that one that does not come is asked for once
  let laying = false;
  // {id, chat, lead, before, intent}: what stands behind it because the page put it there; `before` is the chat the
  // person left for the page. Any choice of theirs ends that (run-registry.js intent).
  let laid = null;
  let seed = "";                   // the words in the field when it became this project's
  let frame = 0, stepping = 0;
  let asked = "";
  let resting = 0;
  let layout = "";
  let scrolling = 0, pending = false;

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
  const NEEDS = ["asking", "failed"];
  // `later`: it goes on by itself once its plan is free again.
  const WORKS = ["running", "queued", "later"];
  const works = item => WORKS.includes(item.state);
  const needs = item => NEEDS.includes(item.state);

  // ---- What there is ---------------------------------------------------------------

  // Reading clears the live notification. Only the worker's own entry knows
  // whether it finished, stopped or failed after that.
  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id)), here = new Set(chats.map(chat => chat.id));
    const main = projects.leadOf(id);
    const items = chats.map(chat => {
      const own = projects.standing(chat.id), task = App.connectTasks.get(chat.id), title = chat.title || chat.query || "";
      // The inbox may be holding its rows still under a finger. The task
      // stream already knows about a worker that entered the queue.
      const saved = chat.task?.state;
      const current = task?.state || own.state;
      const waiting = ["queued", "later"].includes(saved);
      const starting = saved === "running" && !current && App.taskRows.given(chat).state === "running";
      const state = [...WORKS, ...NEEDS, "done"].includes(current) ? current : waiting || starting ? saved : "";
      return { id: chat.id, title, state, own, task, worker: chat.task, lead: chat.id === main?.id, part: here.has(App.connectTasks.partOf(chat)), gist: App.connectTasks.gist(chat.id) || own.gist || chat.gist || "",
        plan: App.connect.author?.(chat.id) || task?.plan || "", pictures: chat.task?.pictures || [], updates: chat.task?.updates || [], time: Math.max(own.at || 0, App.connectTasks.endedAt(chat.id), App.chatList.toTime(chat.timestamp) || 0) };
    });
    const parts = items.filter(item => item.part), lead = items.find(item => item.lead);
    // While its tasks work, the project chat only waits for them, and says how it went once all of them are over.
    const divided = parts.some(works);
    if (lead?.state === "done" && (divided || parts.some(needs) || projects.halted(lead.id))) lead.state = "";
    const asks = [...items.filter(item => item.state === "asking").sort((one, other) => (one.own.since || 0) - (other.own.since || 0)),
      ...items.filter(item => item.state === "failed").sort((one, other) => (other.own.at || 0) - (one.own.at || 0))];
    const busy = items.filter(item => works(item) && !(item.lead && divided && item.state === "running")), at = new Map(busy.map(item => [item.id, item]));
    const { running, queued } = App.taskRows.sorted(busy.map(item => ({ ...(item.task || { id: item.id, since: item.own.since || 0, ended: 0 }), state: item.state })));
    const stands = new Set([...asks, ...busy].map(item => item.id));
    const rest = items.filter(item => !stands.has(item.id)).sort((one, other) => other.time - one.time);
    const finished = [], others = [];
    for (const item of rest) {
      if (item.lead || (!item.worker && item.state !== "done")) continue;
      const result = item.state || item.worker?.state, done = result === "done";
      const status = done ? "" : ["stopped", "failed"].includes(result) ? App.taskRows.word(item.worker) : App.t("Status unknown");
      // A separate key keeps the result in Updates, with its pictures and unread mark.
      (done ? finished : others).push({ ...item, key: `task ${item.id}`, state: done ? "finished" : "other",
        said: status, gist: "", pictures: [] });
    }
    return { main, asks, working: running.map(task => at.get(task.id)), waiting: queued.map(task => at.get(task.id)), finished, others,
      busy: items.some(item => works(item) || item.state === "asking"),
      latest: [...rest.map(ended), ...items.flatMap(posted)].sort((one, other) => other.time - one.time) };
  }
  // The end of a chat shows its last picture, unless an update has shown it. A project chat that is still open here only
  // waits for its tasks: what stands there is what it said last.
  function ended(item) {
    const told = new Set(item.updates.flatMap(update => update.pictures)), last = item.pictures.at(-1);
    return { ...item, state: works(item) ? "" : item.state, pictures: last && !told.has(last.id) ? [last] : [] };
  }
  const posted = item => item.updates.map(update => ({ ...item, key: `${item.id} ${update.id}`, state: "", gist: "", said: update.text, time: App.chatList.toTime(update.at) || 0,
    pictures: update.pictures.map(id => item.pictures.find(picture => picture.id === id)).filter(Boolean) }));

  // ---- Whose words these are --------------------------------------------------------

  const nameOf = item => (item.lead ? App.t("Project chat") : item.title || App.t("New chat"));
  // The mark of the plan that answers there and the name of the chat: on a card, and at the head of a row.
  function source(className) {
    const at = given(element("span", className)), mark = element("span", "project-from-mark"), name = element("span", "project-from-name");
    mark.setAttribute("aria-hidden", "true");
    at.append(mark, name);
    return { at, mark, name, plan: null };
  }
  function dressSource(from, item) {
    say(from.name, nameOf(item));
    if (from.plan === item.plan) return;
    from.plan = item.plan;
    const family = App.connect.PROVIDERS[item.plan]?.family;
    from.mark.replaceChildren(...(family ? [App.createModelMark(family)] : []));
  }

  // ---- What waits for the person -----------------------------------------------------

  // The question itself, answered as in its chat (order-asks.js). One that no button answers, a failure and a question
  // that is still on its way stand there in words and lead to the chat.
  const cards = new Map();         // chat -> {node, plain, host, reader, key}
  const answered = new Map();      // chat -> the question answered here, before its computer has said so
  const keyOf = task => `${task.request} ${task.ask}`;

  function makeCard(item) {
    const card = element("section", "project-ask"), plain = Object.assign(element("button", "project-ask-plain"), { type: "button" });
    const words = given(element("strong", "project-ask-words")), why = given(element("span", "project-ask-why")), from = source("project-from");
    plain.append(words, why);
    plain.addEventListener("click", () => go(item.id));
    const host = Object.assign(element("div", "agent-hold"), { hidden: true });
    card.append(from.at, plain, host);
    card.dataset.flow = `ask ${item.id}`;
    const made = { node: card, from, plain, words, why, host, reader: null, key: "" };
    cards.set(item.id, made);
    return made;
  }
  function follow(card, item) {
    const { task } = item, key = task?.ask && item.state === "asking" && App.connect.chat(item.id) ? keyOf(task) : "";
    if (card.key === key) return;
    card.key = key;
    card.reader?.close();
    card.reader = key ? App.orderAsks.follow(task, { changed: () => schedule(), answered: hold => { answered.set(item.id, hold); schedule(); } }) : null;
  }
  function dressCard(card, item) {
    const line = item.state === "asking" ? (item.task ? App.connectTasks.line(item.task) : item.own.asks) : item.task ? App.connectTasks.line(item.task) : App.t(item.own.spent ? "Today’s allowance is used up" : "The answer couldn’t be completed.");
    dressSource(card.from, item);
    say(card.words, line || App.t("Needs you"));
    card.why.hidden = true;
    follow(card, item);
    if (card.reader) {
      App.orderAsks.draw(card.host, card.reader, item.task, node("projectPageTitle"));
      const at = card.host.firstElementChild;
      if (at && !at._way && at.matches(".is-question")) {
        at._way = true;
        const title = at.querySelector(".agent-hold-title"), way = given(Object.assign(element("button", "project-ask-way"), { type: "button" }));
        way.addEventListener("click", () => go(item.id));
        way.append(...title.childNodes);
        title.append(way);
      }
    } else if (!card.host.hidden) card.host.hidden = true;
    card.plain.hidden = !card.host.hidden;
  }
  function rest() {
    for (const card of cards.values()) {
      card.reader?.close();
      Object.assign(card, { reader: null, key: "" });
      Object.assign(card.host, { hidden: true, _hold: null }).replaceChildren();
    }
  }
  function dropCard(key, card) {
    cards.delete(key);
    card.reader?.close();
    const held = card.node.contains(document.activeElement);
    const gone = () => { shifting(() => card.node.remove()); };
    if (held) node("projectPageTitle").focus({ preventScroll: true });
    card.node.inert = true;
    if (App.motion?.leave && card.node.isConnected) App.motion.leave(card.node, gone); else gone();
  }
  function drawAsks(asks) {
    const wanted = asks.filter(item => !(item.state === "asking" && item.task?.ask && answered.get(item.id) === item.task.ask));
    for (const key of answered.keys()) if (!asks.some(item => item.id === key && item.state === "asking")) answered.delete(key);
    for (const [key, card] of [...cards]) if (!wanted.some(item => item.id === key)) dropCard(key, card);
    inOrder(node("projectPageAsks"), wanted.map(item => {
      const card = cards.get(item.id) || makeCard(item);
      dressCard(card, item);
      return card.node;
    }));
  }

  // Moved only where it does not stand yet: what is taken out of the page loses its focus.
  function inOrder(host, nodes) {
    let at = host.firstElementChild;
    for (const one of nodes) {
      while (at && App.motion?.isLeaving?.(at)) at = at.nextElementSibling;
      if (at === one) at = at.nextElementSibling;
      else host.insertBefore(one, at);
    }
  }

  // ---- What is at work, and what came of the rest --------------------------------------

  const entries = new Map();       // chat, task result or individual update -> its row
  const keyFor = item => item.key || item.id;
  function makeEntry(item) {
    const row = element("li", "project-entry"), open = Object.assign(element("button", "project-entry-open"), { type: "button" });
    const head = element("span", "project-entry-head"), from = source("project-entry-from"), end = element("span", "project-entry-end");
    const sign = element("span", "project-entry-sign"), time = given(element("span", "project-entry-time")), line = element("span", "project-entry-line"), words = given(element("span", "project-entry-words"));
    end.append(sign, time);
    head.append(from.at, end);
    line.append(words);
    open.append(head, line);
    open.addEventListener("click", () => go(item.id));
    const start = Object.assign(element("button", "project-entry-start"), { type: "button", hidden: true, textContent: App.t("Start anyway") });
    start.addEventListener("click", () => App.connectTasks.begin(item.id));
    row.append(open, start);
    row.dataset.flow = `entry ${keyFor(item)}`;
    const made = { node: row, from, sign, time, line, words, start, state: null, pictures: "" };
    entries.set(keyFor(item), made);
    return made;
  }
  const SIGNS = { running: "Working", queued: "Waiting", later: "Waiting", finished: "Done", done: "Done, not opened yet" };
  const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';
  const CLOCK = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M8 5v3.2l2.1 1.3"/></svg>';
  const wordsNow = item => {
    if (item.said) return item.said;
    if (!works(item)) return item.gist ? App.connectTasks.line({ state: "done", gist: item.gist }) : "";
    const task = App.connectTasks.get(item.id);
    return task ? App.connectTasks.line(task) : App.t(SIGNS[item.state]);
  };
  function dressLine(made, item, moves) {
    const words = wordsNow(item);
    // What it is doing changes under the reader's eyes; a result does not.
    if (moves && works(item)) App.taskRows.swap(made.words, words); else say(made.words, words);
    made.line.hidden = !words;
    const task = works(item) && App.connectTasks.get(item.id);
    say(made.time, works(item) ? (item.state === "running" && task ? App.connectTasks.age(task) : "") : App.projectsPage.timeOf(item.time));
  }
  function dressEntry(made, item) {
    dressSource(made.from, item);
    dressLine(made, item, made.state === item.state);
    const override = item.state === "queued" && ["memory", "easy"].includes(item.task?.short);
    if (made.start.hidden === override) made.start.hidden = !override;
    if (override) made.start.setAttribute("aria-label", App.t("Start “{chat}” anyway", { chat: nameOf(item) }));
    if (made.state !== item.state) {
      made.state = made.node.dataset.state = item.state;
      const word = SIGNS[item.state] || "";
      made.sign.hidden = !word;
      made.sign.classList.toggle("spinner", item.state === "running");
      made.sign.innerHTML = ["done", "finished"].includes(item.state) ? TICK : ["queued", "later"].includes(item.state) ? CLOCK : "";
      if (word) { made.sign.setAttribute("role", "img"); made.sign.setAttribute("aria-label", App.t(word)); }
      else { made.sign.removeAttribute("role"); made.sign.removeAttribute("aria-label"); }
    }
    const pictures = works(item) ? [] : item.pictures, key = pictures.map(picture => picture.id).join(), kept = made.node.querySelector(".project-entry-pictures");
    const broken = kept?.querySelector(".is-failed") && App.connect.devices().find(device => device.id === App.connect.chat(item.id)?.device)?.online;
    if (made.pictures === key && !broken) return;
    made.pictures = key;
    kept?.remove();
    if (!key) return;
    const frames = element("div", "project-entry-pictures");
    // The whole row opens the chat, in which they can be looked at.
    frames.inert = true;
    frames.append(...pictures.map(picture => {
      const frame = element("div", "project-entry-picture");
      frame.append(App.agentWorkspace.pictureTile(item.id, { ...picture, title: picture.title || item.title }, () => null, []));
      return frame;
    }));
    made.node.append(frames);
  }
  const rowsOf = items => items.map(item => {
    const made = entries.get(keyFor(item)) || makeEntry(item);
    dressEntry(made, item);
    return made.node;
  });
  function taskGroup() {
    if (chosen && !found[chosen].length) chosen = null;
    return chosen ?? (found.working.length ? "working" : found.waiting.length ? "waiting" : "");
  }
  // An account project knows which chats it lacks. A folder project can
  // have tasks further down its computer's list without knowing their ids.
  function hasOlder(project) {
    const device = project?.folder?.device;
    return App.connectChats?.hasMore?.(device) && (device || (projects.onPage(id) && projects.absent().length));
  }
  async function older(event) {
    if (!found || !isOpen() || id !== idOfPath()) return;
    const project = projects.about(id), which = id, account = window.auth?.currentUser;
    if (!project) return;
    const current = () => isOpen() && id === which && idOfPath() === which && window.auth?.currentUser === account;
    const count = projects.chatsOf(id).length, button = event.currentTarget;
    button.disabled = true;
    say(button, App.t("Loading chats…"));
    try {
      // As in search, bound a single request to look further through unrelated chats.
      for (let page = 0; page < 10 && current() && hasOlder(project); page += 1) {
        const loaded = await App.connectChats.loadMore(project.folder?.device);
        if (!loaded) {
          if (current()) App.showPopup?.("This project’s chats couldn’t be loaded. Try again.");
          break;
        }
        if (projects.chatsOf(which).length > count) break;
      }
    } finally {
      button.disabled = false;
      say(button, App.t("Look for older tasks"));
      if (current()) schedule();
    }
  }
  function drawEntries() {
    const { latest } = found;
    const group = taskGroup(), all = group ? found[group] : [];
    const tasks = expanded === group ? all : all.slice(0, TASK_PREVIEW);
    const shown = more ? latest : latest.slice(0, SHOWN), wanted = new Set([...tasks, ...shown].map(keyFor));
    for (const [key, made] of entries) if (!wanted.has(key)) { made.node.remove(); entries.delete(key); }
    const earlier = node("projectPageOlder"), any = Object.keys(GROUPS).some(key => found[key].length);
    earlier.hidden = !hasOlder(projects.about(id));
    node("projectPageTasks").hidden = !any && earlier.hidden;
    node("projectPageTasks").querySelector(".project-counts").hidden = !any;
    for (const [key, id] of Object.entries(GROUPS)) {
      const button = node(id), list = node(button.getAttribute("aria-controls")), count = found[key].length;
      say(button.querySelector("b"), String(count));
      button.disabled = !count;
      button.hidden = key === "others" && !count;
      button.setAttribute("aria-expanded", String(key === group));
      list.hidden = key !== group;
      if (!list.hidden) inOrder(list, rowsOf(tasks));
    }
    node("projectPageAll").hidden = tasks.length === all.length;
    inOrder(node("projectPageLatest"), rowsOf(shown));
    node("projectPageRest").hidden = !shown.length;
    node("projectPageMore").hidden = shown.length === latest.length;
  }
  // Between two drawings only what those at work are doing moves on, and their clocks.
  function stepOn() {
    if (!isOpen() || drawn !== id) return;
    for (const item of found?.working || []) if (entries.has(item.id)) dressLine(entries.get(item.id), item, true);
  }

  // ---- Nothing jumps -----------------------------------------------------------------

  // What comes makes room little by little: what stood there glides to its new place, and where the reader has scrolled,
  // it stays where it is instead.
  let deep = false;
  function shifting(change) {
    // Never animate a group and its children together: that doubles the
    // first displacement when a worker changes group.
    const inner = node("projectPageInner"), flow = () => [...inner.querySelectorAll(".project-ask, .project-entry, .project-group:not([hidden]) > h2")];
    if (deep || drawn !== id || inner.hidden || !isOpen() || document.hidden || App.projectsPage?.moving()) { change(); return; }
    const top = one => one.getBoundingClientRect().top;
    const scrolled = window.scrollY > 40;
    const moves = !scrolled && !App.motion?.reduced?.() && inner.animate;
    if (!moves && !scrolled) { change(); return; }
    const before = new Map();
    for (const one of flow()) {
      const rect = one.getBoundingClientRect();
      if (rect.top >= window.innerHeight) break;
      if (rect.bottom > 0) before.set(one, rect.top);
    }
    deep = true;
    try { change(); } finally { deep = false; }
    if (scrolled) {
      const held = [...before.keys()].find(one => one.isConnected && !one.closest("[hidden]"));
      if (held) {
        const by = top(held) - before.get(held);
        if (Math.abs(by) >= 1) window.scrollBy(0, by);
      }
      return;
    }
    const timing = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
    const visible = [];
    for (const one of flow()) {
      const rect = one.getBoundingClientRect();
      if (rect.top >= window.innerHeight) break;
      if (rect.bottom > 0) visible.push([one, before.has(one) ? before.get(one) - rect.top : null]);
    }
    for (const [one, by] of visible) {
      if (by === null) one.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      else if (Math.abs(by) >= 1) one.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], timing);
    }
  }

  // ---- The chat behind it ------------------------------------------------------------

  const registry = () => App.runRegistry;
  const shown = () => registry().visible()?.bookmark?.id || registry().getSelectedConversationIdentity()?.bookmarkId || "";
  const still = () => Boolean(laid) && laid.intent === registry().intent();
  const lead = () => (id ? projects.canLead(id)?.id || "" : "new");
  const words = () => node("questionInput")?.value || "";
  const writing = () => Boolean(words().trim()) && words() !== seed;
  const touch = () => window.matchMedia("(pointer: coarse)").matches;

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
  const reached = () => !App.connect?.allowed?.().length || !["idle", "loading"].includes(App.connect.status());

  // Puts the project chat behind the page, or the new chat that becomes it. Nobody chose it: it changes no setting, any
  // choice comes first, and a temporary chat, which would be over with it, stays. A new project somebody asked for.
  function lay(main) {
    if (laying || ours(main) || registry().opening() || registry().awaited()) return;
    if (id && (!reached() || App.temporaryChat?.current?.() || (App.temporaryChat?.armed?.() && words().trim()))) return;
    // Its older chats may hold a project chat.
    if (id && !main && !projects.about(id).folder && !projects.hasChats(id)) return;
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
        if (id) projects.startLead(id); else projects.startNew();
        laid = { id, chat: "", lead: lead(), before, intent: registry().intent() };
      }
    } finally { laying = false; }
    // A new project is there to be written. Everywhere else the new chat takes the focus only from nobody, and a
    // finger never asked for the keyboard.
    if (!id && !touch()) { requestAnimationFrame(() => { if (isOpen() && !id && laid) field?.focus({ preventScroll: true }); }); return; }
    if (document.activeElement === field && focused !== field && (focused !== document.body || touch())) {
      field.blur();
      if (focused !== document.body) focused?.focus?.({ preventScroll: true });
    }
  }

  // The field in the one line that a chat has it in, whether a chat is behind the page or a new one (composer.css).
  function shape(own) {
    if (document.body.classList.contains("is-project-field") === own) return;
    document.body.classList.toggle("is-project-field", own);
    if (!own && document.body.classList.contains("is-project-sending")) {
      // The next frame has the chat's width. The native editor needs no web measurement.
      requestAnimationFrame(() => { if (!isOpen()) App.resizeQuestionInput?.(); });
    } else App.resizeQuestionInput?.();
  }

  function field(main) {
    const there = ours(main);
    if (there && !document.body.classList.contains("is-project-laid")) seed = words();
    // It came, so it may be asked for again when something takes it away.
    if (there) tried = "";
    document.body.classList.toggle("is-project-laid", there);
    shape(there && Boolean(id));
    // The words in it (agent-chat.js).
    if (there) App.agentChat?.syncComposer?.();
  }

  // ---- The page ------------------------------------------------------------------------

  function render() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!isOpen()) return;
    const now = idOfPath();
    if (now !== id) turnTo(now);
    const project = id ? projects.about(id) : null;
    // Its message did not go out: back on the page the project begins once more.
    if (id && !project && known() && window.history.state?.begins) {
      window.history.replaceState({ ...window.history.state, begins: false }, "", window.location.pathname);
      id = "";
    }
    const missing = Boolean(id) && !project && known();
    node("projectPageStart").hidden = Boolean(id);
    node("projectPageEmpty").hidden = !missing;
    node("projectPageInner").hidden = !project;
    node("projectPageMenu").hidden = !project;
    if (document.body.classList.contains("is-project-new") === Boolean(id)) {
      document.body.classList.toggle("is-project-new", !id);
      App.agentChat?.renderShell?.();
    }
    if (missing) say(node("projectPageEmpty"), away() ? App.t("This project appears once {computer} is reachable.", { computer: away().name }) : App.t("This project isn’t here anymore."));
    if (id && !project) { asked = tried = ""; clear(); document.body.classList.remove("is-project-laid"); shape(false); return; }
    if (!id) { lay(null); field(null); return; }
    // An older chat of the project may stand in no page of the list yet.
    if (asked !== id) {
      const which = asked = id;
      const waiting = !project.folder && !projects.hasChats(id);
      Promise.resolve(projects.bring(id)).then(() => {
        // Only a missing chat list holds the field back. A cached list or a
        // folder already had its turn below. Changes announce themselves.
        if (waiting && isOpen() && which === id && idOfPath() === which) render();
      });
    }
    draw(project);
    lay(found.main);
    field(found.main);
  }
  function turnTo(which) {
    id = which;
    more = false;
    chosen = null;
    expanded = "";
    found = null;
    clear();
  }
  function draw(project) {
    found = lists();
    say(node("projectPageTitle"), project.name);
    node("projectPageChat").hidden = !found.main;
    const device = project.folder?.device || App.connect.chat(found.main?.id || "")?.device;
    const easy = device && (App.connectAccess?.of?.(device)?.easy === true
      || found.waiting.some(({ task }) => task?.device === device && task.short === "easy"));
    node("projectPageEasy").hidden = !easy || !App.computerLoad?.goEasy;
    found.device = device;
    const next = JSON.stringify([found.asks, found[taskGroup()] || [], more ? found.latest : found.latest.slice(0, SHOWN)]
      .map(group => group.map(keyFor)));
    const update = () => {
      drawAsks(found.asks);
      drawEntries();
    };
    if (next === layout) update(); else shifting(update);
    layout = next;
    drawn = id;
  }
  function behind(which) {
    const project = projects.about(which);
    if (isOpen() || !project) return false;
    if (id !== which) turnTo(which);
    node("projectPageStart").hidden = node("projectPageEmpty").hidden = true;
    node("projectPageInner").hidden = node("projectPageMenu").hidden = false;
    draw(project);
    return true;
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function clear() {
    layout = "";
    drawn = "";
    for (const { node: card, reader } of cards.values()) { reader?.close(); card.remove(); }
    for (const made of entries.values()) made.node.remove();
    for (const map of [cards, answered, entries]) map.clear();
  }

  // Into one of its chats, from which Back leads here.
  function go(chat) {
    const there = shown() === chat && !registry().opening();
    if (!there && touch()) {
      // The local store can take several frames. Leave the project painted
      // until the chosen chat or its own loading view can replace it.
      const from = id;
      window.openBookmark?.(chat, { fromProject() {
        if (!isOpen() || id !== from || idOfPath() !== from) return false;
        laid = null;
        App.watch.onward(chat);
        // A different chat can already be in the local store. It will
        // measure its first turns before the app answers about the editor.
        App.nativeChat?.prepareThread?.();
        return true;
      } });
      return;
    }
    laid = null;
    App.watch.onward(chat);
    if (there) {
      App.nativeChat?.prepareThread?.();
      App.chatScroll?.opened?.({ running: works(App.connectTasks.get(chat) || {}) });
    } else window.openBookmark?.(chat);
  }

  // The empty string is the page where the first message creates a project.
  function target() {
    return isOpen() && id === idOfPath() && document.body.classList.contains("is-project-laid") && ours(found?.main) ? id : null;
  }
  // The chat behind the page takes its place only if it belongs to this project.
  function show() {
    if (target() === null) return false;
    const chat = shown();
    carry();
    if (!id && window.auth?.currentUser) {
      // Called as its chat will be, also by a file or a passage without words.
      const said = App.quote?.compose?.(words()) ?? words(), made = projects.begin((App.lineNotes?.brief(said) ?? said).trim() || App.attachments?.messageText?.());
      window.history.replaceState({ ...window.history.state, begins: true }, "", `${window.location.pathname}#${encodeURIComponent(made)}`);
    } else if (!id) App.composerInvite?.forProject();
    laid = null;
    App.watch.onward(chat);
    return true;
  }
  // The words go up from the field to where they stand in the chat, as the field goes to its place there (app-core.js
  // glideComposer).
  const COMES_WITHIN_MS = 1500;
  // The words over the field of a new project go as those of the other start screen do.
  function fadeStart() {
    const start = node("projectPageStart"), at = start.getBoundingClientRect();
    if (!start.animate || App.motion?.reduced?.()) return;
    const left = start.cloneNode(true);
    left.querySelectorAll("[id]").forEach(one => one.removeAttribute("id"));
    Object.assign(left, { id: "", className: "project-start-left", inert: true });
    left.setAttribute("aria-hidden", "true");
    Object.assign(left.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px` });
    document.body.append(left);
    left.animate([{ opacity: 1 }, { opacity: 0 }], { duration: App.motion?.ms?.("state") ?? 180, easing: App.motion?.ease?.("in") || "ease-in", fill: "forwards" }).finished
      .finally(() => left.remove());
  }
  function carry() {
    const said = words().trim().slice(0, 40), from = node("questionInput")?.getBoundingClientRect().top, until = performance.now() + COMES_WITHIN_MS;
    // The start screen lies between this page and a new chat.
    document.body.classList.add("is-project-sending");
    if (!id) fadeStart();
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

  function gone() {
    if (isOpen() || App.projectsPage?.moving()) return;
    clearTimeout(scrolling);
    scrolling = 0;
    pending = false;
    document.body.classList.remove("is-project-laid", "is-project-new");
    shape(false);
    clearTimeout(resting);
    resting = setTimeout(() => { if (!isOpen()) rest(); }, READ_ON_MS);
    App.connectAccess?.chip();
    App.agentChat?.renderShell?.();
    // The new chat was only for the page.
    if (!still() || laid.chat || laid.id === null) return;
    laid.id = null;
    projects.disarm();
  }
  function leaves(which) {
    if (!isOpen() || which !== id) return null;
    App.watch.openProjects({ anew: false });
    return ({ focus = false } = {}) => App.watch.openProject(which, { focus });
  }

  // The computer a folder lies on, while it cannot say anything of it.
  const away = () => (id.includes("/") && App.connect?.devices?.().find(device => device.id === id.split("/")[0] && !device.online)) || null;

  // Whether what is not there by now is gone or away: the account and its computers have answered.
  const known = () => window.__consensioAuthState?.known === true && (!window.__consensioAuthState.uid
    || (projects.heard() && (!id.includes("/") || !App.connect?.allowed?.().length || (App.connect.status() === "ready" && (Boolean(away()) || App.connectTasks.connected())))));

  function schedule(change = {}) {
    if (!isOpen()) return;
    if (scrolling) { pending = true; return; }
    // Steps come many times a second: they write into the rows that are there.
    if (change.steps || change.tick) { stepping ||= requestAnimationFrame(() => { stepping = 0; stepOn(); }); return; }
    if (!frame && isOpen()) frame = requestAnimationFrame(render);
  }

  // A programmatic correction during iOS momentum stops that momentum.
  // Coalesce the updates, never a choice of project or a direct send.
  window.addEventListener("scroll", () => {
    if (!isOpen() || !touch()) return;
    clearTimeout(scrolling);
    scrolling = setTimeout(() => {
      scrolling = 0;
      if (pending) { pending = false; schedule(); }
    }, 120);
  }, { passive: true });

  // WebKit can blur on touch-down, then deliver the click to an update as
  // the keyboard moves away. The first tap outside an empty editor dismisses it.
  let dismissing = false;
  document.addEventListener("pointerdown", event => {
    dismissing = event.pointerType === "touch" && isOpen() && !words().trim()
      && document.activeElement === node("questionInput") && Boolean(event.target.closest?.("#projectPageInner"))
      && !event.target.closest(".project-actions, .project-counts, .project-ask, .project-entry-start, .project-more");
  }, true);
  node("projectPageInner")?.addEventListener("click", event => {
    if (!dismissing || !event.detail || !event.target.closest?.(".project-entry-open")) return;
    dismissing = false;
    event.preventDefault();
    event.stopPropagation();
    node("questionInput")?.blur();
  }, true);

  node("projectPageBack")?.addEventListener("click", () => App.watch.openProjects({ anew: false }));
  node("projectPageChat")?.addEventListener("click", () => {
    if (isOpen() && id === idOfPath() && found?.main) go(found.main.id);
  });
  node("projectPageEasy")?.addEventListener("click", async event => {
    const button = event.currentTarget, device = found?.device;
    if (!device || !isOpen() || id !== idOfPath()) return;
    button.disabled = true;
    try {
      const trouble = await App.computerLoad.goEasy(device, false);
      if (!trouble && found?.device === device) button.hidden = true;
      App.toast?.(trouble ? { message: trouble, tone: "error" }
        : { message: App.t("Go easy is off on {computer}.", { computer: App.connect.deviceName(device) }) });
    } finally { button.disabled = false; }
  });
  for (const [key, button] of Object.entries(GROUPS)) {
    node(button)?.addEventListener("click", () => {
      if (!found || !isOpen() || id !== idOfPath()) return;
      chosen = taskGroup() === key ? "" : key;
      expanded = "";
      drawEntries();
    });
  }
  node("projectPageAll")?.addEventListener("click", () => {
    if (!found || !isOpen() || id !== idOfPath()) return;
    expanded = taskGroup();
    if (!expanded) return;
    drawEntries();
    const button = node(GROUPS[expanded]);
    node(button.getAttribute("aria-controls")).children[TASK_PREVIEW]?.querySelector("button")?.focus({ preventScroll: true });
  });
  node("projectPageOlder")?.addEventListener("click", older);
  node("projectPageMore")?.addEventListener("click", () => { more = true; drawEntries(); });
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    App.projectMenu.open(event.currentTarget, id, { keyboard: event.detail === 0, chat: Boolean(found?.main),
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.busy ? stopAll : null });
  });
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) { laid = null; clear(); } schedule(); });
  window.addEventListener("consensio:view-changed", event => {
    tried = "";
    if (event.detail?.page === "project") { render(); return; }
    gone();
    // A step back in the browser still asks for the chat before (chat-address.js), and so does the way that closed it.
    if (!window.history.state?.watchPage) setTimeout(() => { if (!isOpen()) laid = null; });
  });
  const VIEWS = ["opening", "opening-failed", "visible", "visible-cleared", "saved-view", "conversation-selected", "cleared"];
  window.addEventListener("consensio:run-registry-change", event => { if (VIEWS.includes(event.detail?.type)) schedule(); });
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render(), target, show, leaves, gone, behind, laying: () => laying,
    // The chat the person left for the page ("" for a new one), while another one stands there only for the page;
    // else null (chat-address.js).
    before: () => (still() ? laid.before : null) });
  render();
})();
